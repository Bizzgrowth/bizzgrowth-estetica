# Configuración de Chatwoot para Bizzgrowth CRM. Lo ejecuta ops/chatwoot/configurar.sh con
# `rails runner -` dentro del contenedor de Chatwoot. Idempotente: lo que ya existe no se duplica.
#
# Entrada (variables de entorno): NEGOCIO_NOMBRE, IDIOMA, ADMIN_EMAIL, ADMIN_NOMBRE, ADMIN_PASSWORD,
# BANDEJA (id o nombre; vacía = la bandeja por defecto), BANDEJA_NOMBRE, ZONA, URL_AGENTE, URL_CRM,
# PANEL_URL, BOT_SECRETO, ETIQUETAS (JSON, las que usa el agente).
# Salida: líneas «SALIDA CLAVE=valor» que lee configurar.sh. Los tokens nunca se imprimen en otra forma.
require 'json'
require 'securerandom'

def env(nombre, defecto = '')
  valor = ENV[nombre].to_s.strip
  valor.empty? ? defecto : valor
end

def salida(clave, valor)
  puts "SALIDA #{clave}=#{valor}"
end

def info(texto)
  puts "  #{texto}"
end

# -- 1. Cuenta y administrador humano
cuenta = Account.first
if cuenta.nil?
  cuenta = Account.create!(name: env('NEGOCIO_NOMBRE', 'Mi negocio'), locale: env('IDIOMA', 'es'))
  info "[+] cuenta «#{cuenta.name}» (#{cuenta.id})"
else
  info "[=] cuenta «#{cuenta.name}» (#{cuenta.id})"
end
salida 'CHATWOOT_CUENTA_ID', cuenta.id

correo = env('ADMIN_EMAIL')
raise 'falta ADMIN_EMAIL' if correo.empty?
admin = User.find_by(email: correo)
if admin.nil?
  clave = env('ADMIN_PASSWORD')
  raise 'falta ADMIN_PASSWORD' if clave.empty?
  admin = User.create!(name: env('ADMIN_NOMBRE', 'Administrador'), email: correo, password: clave,
                       password_confirmation: clave, confirmed_at: Time.now, type: 'SuperAdmin')
  info "[+] administrador #{correo}"
else
  info "[=] administrador #{correo}"
end
AccountUser.find_or_create_by!(account: cuenta, user: admin) { |au| au.role = :administrator }
begin
  # Sin el asistente de primer arranque de Chatwoot.
  Redis::Alfred.delete(Redis::Alfred::CHATWOOT_INSTALLATION_ONBOARDING)
rescue StandardError
  nil
end
salida 'CRM_CHATWOOT_TECNICOS', admin.id

# -- 2. Bandeja que atenderán el agente y el CRM
referencia = env('BANDEJA')
bandeja = nil
if referencia.empty?
  nombre = env('BANDEJA_NOMBRE', 'WhatsApp')
  bandeja = cuenta.inboxes.find_by(name: nombre)
  if bandeja.nil?
    canal = Channel::Api.create!(account: cuenta)
    bandeja = Inbox.create!(account: cuenta, name: nombre, channel: canal, timezone: env('ZONA', 'UTC'))
    info "[+] bandeja «#{nombre}» (#{bandeja.id}), tipo API: para WhatsApp real conecta un número y vuelve a correr con --bandeja"
  else
    info "[=] bandeja «#{nombre}» (#{bandeja.id})"
  end
else
  bandeja = referencia =~ /\A\d+\z/ ? cuenta.inboxes.find_by(id: referencia.to_i) : cuenta.inboxes.find_by(name: referencia)
  if bandeja.nil?
    raise "no hay una bandeja «#{referencia}». Hay: #{cuenta.inboxes.map { |i| "#{i.id} «#{i.name}»" }.join(', ').presence || 'ninguna'}"
  end
  info "[=] bandeja «#{bandeja.name}» (#{bandeja.id})"
end
InboxMember.find_or_create_by!(inbox: bandeja, user: admin)
salida 'CHATWOOT_INBOX_ID', bandeja.id

# -- 3. Agent bot: Chatwoot le entrega cada mensaje al agente de IA
bot = AgentBot.find_by(account_id: cuenta.id, name: 'Agente IA') || AgentBot.new(account: cuenta, name: 'Agente IA')
bot.outgoing_url = env('URL_AGENTE', 'http://agente-ia:4100/webhooks/chatwoot')
secreto = env('BOT_SECRETO')
bot.secret = secreto if secreto.length >= 16
nuevo_bot = bot.new_record?
bot.save!
bot.reload
enlace = AgentBotInbox.find_or_initialize_by(inbox_id: bandeja.id)
enlace.agent_bot = bot
enlace.account = cuenta if enlace.respond_to?(:account=)
enlace.status = :active
enlace.save!
info "#{nuevo_bot ? '[+]' : '[=]'} agent bot «#{bot.name}» (#{bot.id}) → #{bot.outgoing_url}, atiende la bandeja #{bandeja.id}"
salida 'CHATWOOT_BOT_TOKEN', bot.access_token.token

# -- 4. Equipos
def equipo(cuenta, nombre, descripcion)
  e = cuenta.teams.find_by(name: nombre)
  return e if e
  Team.create!(account: cuenta, name: nombre, description: descripcion, allow_auto_assign: true)
end
escalado = equipo(cuenta, 'Atención', 'Atiende los chats y lo que escala el agente de IA.')
recepcion = equipo(cuenta, 'Recepción', 'Respuestas a los recordatorios y las confirmaciones.')
TeamMember.find_or_create_by!(team: escalado, user: admin)
info "[ok] equipos «#{escalado.name}» (#{escalado.id}) y «#{recepcion.name}» (#{recepcion.id})"
salida 'CHATWOOT_EQUIPO_ESCALADO_ID', escalado.id
salida 'CHATWOOT_EQUIPO_RECEPCION_ID', recepcion.id

# -- 5. Usuarios técnicos del sistema (no se borran: sus tokens usan el CRM y el agente)
con_bot = AgentBotInbox.where(inbox_id: cuenta.inboxes.pluck(:id), status: :active).pluck(:inbox_id).uniq.sort
de_la_cuenta = cuenta.inboxes.pluck(:id)
equipos = cuenta.teams.pluck(:id)
TECNICOS = [
  { clave: 'ADMIN', nombre: 'Sistema · CRM administración (no borrar)', email: 'crm.admin@usuarios-tecnicos.invalid', rol: :administrator, bandejas: [] },
  { clave: 'ENVIO', nombre: 'Sistema · CRM envíos (no borrar)', email: 'crm.automatico@usuarios-tecnicos.invalid', rol: :agent, bandejas: [bandeja.id] },
  { clave: 'LECTURA', nombre: 'Sistema · Agente IA lectura (no borrar)', email: 'agente.lectura@usuarios-tecnicos.invalid', rol: :agent, bandejas: con_bot }
].freeze
ids = []
TECNICOS.each do |t|
  usuario = nil
  ActiveRecord::Base.transaction do
    usuario = User.from_email(t[:email])
    if usuario.nil?
      clave = "1!aA#{SecureRandom.alphanumeric(40)}" # nadie la conoce: el usuario solo trabaja con su token
      usuario = User.new(email: t[:email], name: t[:nombre], password: clave, password_confirmation: clave)
      usuario.skip_confirmation!
      usuario.save!
    end
    usuario.update!(name: t[:nombre]) if usuario.name != t[:nombre]
    miembro = AccountUser.find_or_initialize_by(account_id: cuenta.id, user_id: usuario.id)
    miembro.role = t[:rol]
    miembro.availability = :offline
    miembro.auto_offline = false
    miembro.save!
    actuales = InboxMember.where(user_id: usuario.id, inbox_id: de_la_cuenta).pluck(:inbox_id)
    (actuales - t[:bandejas]).each { |i| Inbox.find(i).remove_members([usuario.id]) }
    (t[:bandejas] - actuales).each { |i| Inbox.find(i).add_members([usuario.id]) }
    TeamMember.where(user_id: usuario.id, team_id: equipos).destroy_all
    usuario.create_access_token if usuario.access_token.nil?
  end
  NotificationSetting.where(account_id: cuenta.id, user_id: usuario.id).update_all(email_flags: 0, push_flags: 0)
  usuario.reload
  ids << usuario.id
  info "[ok] usuario técnico «#{t[:nombre]}» (#{usuario.id}), rol #{t[:rol]}, bandejas: #{t[:bandejas].empty? ? 'ninguna' : t[:bandejas].join(', ')}"
  salida "TOKEN_#{t[:clave]}", usuario.access_token.token
end
salida 'CHATWOOT_USUARIOS_TECNICOS', ids.join(',')
salida 'CHATWOOT_BANDEJAS_CRM', con_bot.join(',')
salida 'BANDEJAS_IA', con_bot.join(',')

# -- 6. Etiquetas que usa el agente y atributos de conversación que rellena
etiquetas = begin
  JSON.parse(env('ETIQUETAS', '[]'))
rescue JSON::ParserError
  []
end
etiquetas = (etiquetas + %w[recordatorio-cita ia-agendando agenda-asesora ia-apagada]).uniq
rojas = %w[riesgo-vital]
etiquetas.each do |titulo|
  next if cuenta.labels.exists?(title: titulo)
  cuenta.labels.create!(title: titulo, description: 'La usa el agente de IA o el CRM; no la borres.',
                        color: rojas.include?(titulo) ? '#B3271E' : '#0F7B6C', show_on_sidebar: true)
end
info "[ok] #{etiquetas.size} etiquetas"

def atributo(cuenta, clave, nombre, tipo, valores, descripcion)
  return if CustomAttributeDefinition.exists?(account_id: cuenta.id, attribute_key: clave, attribute_model: :conversation_attribute)
  CustomAttributeDefinition.create!(account: cuenta, attribute_key: clave, attribute_display_name: nombre,
                                    attribute_display_type: tipo, attribute_values: valores,
                                    attribute_description: descripcion, attribute_model: :conversation_attribute)
end
atributo(cuenta, 'tipo_contacto', 'Tipo de contacto', :list, %w[Cliente Lead], 'Lo pone el agente según el CRM.')
atributo(cuenta, 'consentimiento_datos', 'Autorización de datos', :list, %w[pendiente aceptado rechazado], 'Estado de la autorización de tratamiento de datos.')
atributo(cuenta, 'ficha_crm', 'Ficha en el CRM', :link, [], 'Abre la ficha de la persona en el panel.')
atributo(cuenta, 'interes', 'Interés', :text, [], 'Lo que detectó el agente en la conversación.')
atributo(cuenta, 'paso_agenda', 'Paso de la agenda', :list, %w[interes dia_hora datos pago cita],
         'Lo escribe el agente en cada turno y el CRM mueve la tarjeta con él. No editar a mano.')
atributo(cuenta, 'anuncio', 'Anuncio de origen', :text, [], 'Titular del anuncio por el que llegó la conversación. Lo escribe el agente.')
atributo(cuenta, 'anuncio_id', 'Id del anuncio', :text, [], 'Id del anuncio en Meta (source_id). Lo escribe el agente.')
info '[ok] atributos de conversación'

# -- 7. Webhook de cuenta hacia el CRM (acciones por etiqueta). Chatwoot lo firma con su secreto.
url_crm = env('URL_CRM', 'http://api:4000/api/webhooks/chatwoot-etiquetas')
webhook = Webhook.find_by(account_id: cuenta.id, url: url_crm) || Webhook.new(account_id: cuenta.id, url: url_crm)
webhook.subscriptions = ['conversation_updated']
webhook.name = 'CRM · acciones por etiqueta (no borrar)' if webhook.respond_to?(:name=)
webhook.save!
info "[ok] webhook de cuenta → #{url_crm}"
salida 'CRM_CHATWOOT_WEBHOOK_SECRETO', webhook.secret

# -- 8. Pestañas del CRM dentro de Chatwoot (Dashboard Apps) y su cargador de ajustes
panel = env('PANEL_URL').sub(%r{/+\z}, '')
if panel.empty?
  info '[aviso] sin PANEL_URL: no se registran las pestañas ni el cargador'
else
  {
    'Pipeline' => '/chatwoot-pipeline',
    'Respuestas de la IA' => '/chatwoot-respuestas-ia',
    'Instrucciones de la IA' => '/chatwoot-prompt-ia',
    'Campañas' => '/chatwoot-campanas',
    'Servicios y claves' => '/chatwoot-claves'
  }.each do |titulo, ruta|
    contenido = [{ 'type' => 'frame', 'url' => panel + ruta }]
    app = DashboardApp.find_by(account_id: cuenta.id, title: titulo)
    if app
      app.update!(content: contenido)
    else
      DashboardApp.create!(account: cuenta, user: admin, title: titulo, content: contenido)
    end
  end
  etiqueta = %(<script src="#{panel}/chatwoot/cargador.js"></script>)
  mia = %r{<script\b[^>]*\bsrc="[^"]*/chatwoot/(?:cargador|botones-ia)\.js(?:\?[^"]*)?"[^>]*>\s*</script>[ \t]*\r?\n?}
  fila = InstallationConfig.find_or_initialize_by(name: 'DASHBOARD_SCRIPTS')
  resto = fila.value.to_s.gsub(mia, '').sub(/\s+\z/, '')
  fila.value = (resto.empty? ? '' : resto + "\n") + etiqueta + "\n"
  fila.save!
  GlobalConfig.clear_cache
  info "[ok] pestañas del CRM y cargador de ajustes → #{panel}"
end
