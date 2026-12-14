# Chatwoot v4.17.1 FALSO, en Ruby, para ejecutar con ruby local el código que
# crear-bandeja.sh y retirar.sh mandan a `rails runner -`. Lo carga el `docker`
# falso de test/despliegue.test.ts con `ruby -r <este archivo> -`.
#
# Reproduce solo lo que importa para no llamar a Meta (citas del contenedor de
# producción):
#  · Channel::Whatsapp#save! nuevo → after_create :sync_templates y
#    after_commit :setup_webhooks si should_auto_setup_webhooks?
#    (channel/whatsapp.rb:41,44,178-181). setup_webhooks → WebhookSetupService:
#    sin api_key, ArgumentError antes de HTTP (webhook_setup_service.rb:27-30);
#    con api_key, Net::HTTP a graph.facebook.com (facebook_api_client.rb:2).
#    Cualquier error → prompt_reauthorization! (channel/whatsapp.rb:139-143).
#  · destroy! → before_destroy :teardown_webhooks: con api_key, Net::HTTP a
#    graph.facebook.com (webhook_teardown_service.rb:7,25-29), errores tragados.
#  · HealthService (job cada hora): sin api_key, ArgumentError antes de HTTP
#    (health_service.rb:69,81-83); con api_key, Net::HTTP a graph.facebook.com.
#
# Red: debajo de todo va RedFalsa, que nunca abre un socket y apunta cada host
# al que se habría llegado. La guarda del runner (comun.sh) se antepone DESPUÉS
# y queda por encima: si la guarda corta, RedFalsa no ve nada.
require 'json'
require 'net/http'

ARCHIVO_DB = ENV.fetch('FAKE_DB')

class Object
  def blank?
    respond_to?(:empty?) ? empty? : !self
  end

  def present?
    !blank?
  end
end

class NilClass
  def blank?
    true
  end
end

$db = if File.exist?(ARCHIVO_DB)
        JSON.parse(File.read(ARCHIVO_DB))
      else
        { 'seq' => 100, 'canales' => [], 'inboxes' => [], 'enlaces' => [],
          'bots' => [{ 'id' => 1, 'name' => 'Agente IA CRM Negocio', 'account_id' => 1 }],
          'reautorizar' => [], 'red' => [] }
      end
at_exit { File.write(ARCHIVO_DB, JSON.pretty_generate($db)) }

def siguiente_id
  $db['seq'] += 1
end

module RedFalsa
  def request(req, body = nil, &block)
    $db['red'] << "#{req.method} #{address}#{req.path}"
    raise Errno::ECONNREFUSED, "red falsa: #{address}"
  end

  private

  def connect
    $db['red'] << "CONNECT #{address}"
    raise Errno::ECONNREFUSED, "red falsa: #{address}"
  end
end
Net::HTTP.prepend(RedFalsa)

# Lo que hacen FacebookApiClient y HealthService: HTTP a Graph fijo.
def graph_fijo(ruta)
  http = Net::HTTP.new('graph.facebook.com', 443)
  http.use_ssl = true
  http.request(Net::HTTP::Get.new(ruta))
end

module ActiveRecord
  class Base
    def self.transaction
      yield
    end
  end
end

class Consulta
  include Enumerable

  def initialize(fuente, filtro = ->(_x) { true })
    @fuente = fuente
    @filtro = filtro
  end

  def where(cond = nil, **kw)
    return Negacion.new(self) if cond.nil? && kw.empty?

    if cond.is_a?(String)
      raise "consulta no imitada: #{cond}" unless cond == "provider_config->>'simulador' = 'true'"

      return y { |c| c.provider_config['simulador'] == true }
    end
    y { |c| kw.all? { |k, v| c.public_send(k) == v } }
  end

  def or(otra)
    a = @filtro
    b = otra.filtro
    Consulta.new(@fuente, ->(x) { a.call(x) || b.call(x) })
  end

  def y(&f)
    a = @filtro
    Consulta.new(@fuente, ->(x) { a.call(x) && f.call(x) })
  end

  attr_reader :filtro

  def each(&blk)
    @fuente.call.select { |x| @filtro.call(x) }.each(&blk)
  end

  def exists?
    any?
  end

  def pluck(campo)
    map { |x| x.public_send(campo) }
  end

  class Negacion
    def initialize(consulta)
      @consulta = consulta
    end

    def not(**kw)
      @consulta.y { |c| kw.none? { |k, v| c.public_send(k) == v } }
    end
  end
end

module Channel
  class Whatsapp
    attr_accessor :id, :account_id, :phone_number, :provider, :provider_config, :message_templates,
                  :phone_number_health, :phone_number_health_error

    def self.todos
      $db['canales'].map { |h| desde(h) }
    end

    def self.desde(h)
      c = new(account: nil, phone_number: h['phone_number'], provider: h['provider'], provider_config: h['provider_config'])
      c.id = h['id']
      c.account_id = h['account_id']
      c.message_templates = h['message_templates']
      c.phone_number_health = h['phone_number_health'] || {}
      c.phone_number_health_error = h['phone_number_health_error']
      c
    end

    def self.where(*args, **kw)
      Consulta.new(-> { todos }).where(*args, **kw)
    end

    def self.find_by(phone_number:)
      todos.find { |c| c.phone_number == phone_number }
    end

    def initialize(account:, phone_number:, provider:, provider_config:)
      @account_id = account&.id
      @phone_number = phone_number
      @provider = provider
      @provider_config = provider_config.dup
      @message_templates = []
      @phone_number_health = {}
      @phone_number_health_error = nil
    end

    def save!
      nuevo = id.nil?
      if nuevo
        self.id = siguiente_id
        sync_templates
      end
      persistir
      setup_webhooks if nuevo && should_auto_setup_webhooks?
      true
    end

    def should_auto_setup_webhooks?
      provider == 'whatsapp_cloud' && provider_config['source'] != 'embedded_signup'
    end

    def setup_webhooks
      raise ArgumentError, 'Access token is required' if provider_config['api_key'].blank?

      graph_fijo("/v22.0/#{provider_config['phone_number_id']}")
    rescue StandardError
      $db['reautorizar'] |= [id]
    end

    def sync_templates
      # La sincronización real va por WHATSAPP_CLOUD_BASE_URL (el simulador).
      self.message_templates = %w[sim_recordatorio_cita sim_confirmacion_cita sim_novedades_mes].map { |n| { 'name' => n } }
      persistir if id
    end

    def update_column(campo, valor)
      public_send("#{campo}=", valor)
      persistir
    end

    def reload
      self.class.find_by(phone_number: phone_number)
    end

    def inbox
      Inbox.todos.find { |i| i.channel_id == id }
    end

    def reauthorization_required?
      $db['reautorizar'].include?(id)
    end

    def destroy!
      teardown_webhooks
      $db['canales'].reject! { |h| h['id'] == id }
    end

    def teardown_webhooks
      return unless provider == 'whatsapp_cloud' && provider_config['api_key'].present?

      graph_fijo("/v22.0/#{provider_config['phone_number_id']}")
    rescue StandardError
      nil
    end

    def persistir
      h = { 'id' => id, 'account_id' => account_id, 'phone_number' => phone_number, 'provider' => provider,
            'provider_config' => provider_config, 'message_templates' => message_templates,
            'phone_number_health' => phone_number_health, 'phone_number_health_error' => phone_number_health_error }
      $db['canales'].reject! { |x| x['id'] == id }
      $db['canales'] << h
    end
  end
end

class Inbox
  attr_accessor :id, :name, :channel_id, :account_id

  def self.todos
    $db['inboxes'].map { |h| i = new; i.id = h['id']; i.name = h['name']; i.channel_id = h['channel_id']; i.account_id = h['account_id']; i }
  end

  def update!(name:)
    $db['inboxes'].find { |h| h['id'] == id }['name'] = name
    self.name = name
  end

  def destroy!
    canal = Channel::Whatsapp.todos.find { |c| c.id == channel_id }
    $db['inboxes'].reject! { |h| h['id'] == id }
    $db['enlaces'].reject! { |h| h['inbox_id'] == id }
    canal&.destroy!
  end
end

class Account
  attr_reader :id

  def self.find(id)
    new(id)
  end

  def initialize(id)
    @id = id
  end

  def inboxes
    cuenta = self
    o = Object.new
    o.define_singleton_method(:create!) do |name:, channel:|
      h = { 'id' => siguiente_id, 'name' => name, 'channel_id' => channel.id, 'account_id' => cuenta.id }
      $db['inboxes'] << h
      Inbox.todos.find { |i| i.id == h['id'] }
    end
    o
  end
end

class AgentBot
  Bot = Struct.new(:id, :name)

  def self.where(account_id:)
    $db['bots'].select { |b| Array(account_id).include?(b['account_id']) }.map { |b| Bot.new(b['id'], b['name']) }
  end
end

class AgentBotInbox
  attr_accessor :inbox_id, :agent_bot, :status

  def self.find_or_initialize_by(inbox_id:)
    e = new
    e.inbox_id = inbox_id
    h = $db['enlaces'].find { |x| x['inbox_id'] == inbox_id }
    e.instance_variable_set(:@guardado, h)
    e
  end

  def changed?
    h = @guardado
    h.nil? || h['agent_bot_id'] != agent_bot.id || h['status'] != status.to_s
  end

  def save!
    $db['enlaces'].reject! { |x| x['inbox_id'] == inbox_id }
    $db['enlaces'] << { 'inbox_id' => inbox_id, 'agent_bot_id' => agent_bot.id, 'status' => status.to_s }
  end
end

# Lo que haría el job de salud cada hora sobre cada canal (sin guarda: es Sidekiq).
module SaludFalsa
  def self.todas
    Channel::Whatsapp.todos.each do |c|
      begin
        raise ArgumentError, 'API key is missing' if c.provider_config['api_key'].blank?

        graph_fijo("/v24.0/#{c.provider_config['phone_number_id']}")
      rescue StandardError => e
        # persist_health_error (health_service.rb:138-147)
        c.phone_number_health_error = e.message
        c.persistir
      end
    end
  end
end

# Respuestas a las consultas SQL de los scripts, desde el mismo estado.
module SqlFalso
  def self.responder(sql)
    canales = Channel::Whatsapp.todos
    case sql
    when /from channel_whatsapp where phone_number = '([^']+)' and coalesce\(provider_config->>'simulador', ''\) <> 'true'/
      canales.count { |c| c.phone_number == Regexp.last_match(1) && c.provider_config['simulador'] != true }
    when /select i\.id from inboxes i join channel_whatsapp c .* where c\.phone_number = '([^']+)'/m
      canal = canales.find { |c| c.phone_number == Regexp.last_match(1) }
      canal&.inbox&.id.to_s
    when /select coalesce\(provider_config->>'api_key', ''\) = '' from channel_whatsapp where phone_number = '([^']+)'/
      canal = canales.find { |c| c.phone_number == Regexp.last_match(1) }
      canal ? (canal.provider_config['api_key'].to_s.empty? ? 't' : 'f') : ''
    when /coalesce\(phone_number_health_error, ''\) \|\| '\|' \|\| phone_number_health::text from channel_whatsapp where phone_number = '([^']+)'/
      canal = canales.find { |c| c.phone_number == Regexp.last_match(1) }
      canal ? "#{canal.phone_number_health_error}|#{JSON.generate(canal.phone_number_health || {})}" : ''
    when /from agent_bot_inboxes where inbox_id = (\d+) and status = 0/
      n = Regexp.last_match(1).to_i
      $db['enlaces'].count { |e| e['inbox_id'] == n && e['status'] == 'active' }
    when /provider = 'whatsapp_cloud' and phone_number <> '([^']+)'/
      canales.count { |c| c.provider == 'whatsapp_cloud' && c.phone_number != Regexp.last_match(1) }
    when /provider = 'whatsapp_cloud' and coalesce\(provider_config->>'simulador', ''\) <> 'true'/
      canales.count { |c| c.provider == 'whatsapp_cloud' && c.provider_config['simulador'] != true }
    when /from channel_whatsapp where phone_number = '([^']+)' or provider_config->>'simulador' = 'true'/
      canales.count { |c| c.phone_number == Regexp.last_match(1) || c.provider_config['simulador'] == true }
    when /from inboxes where name = '([^']+)'/
      Inbox.todos.count { |i| i.name == Regexp.last_match(1) }
    when /from conversations x where not exists/
      ENV.fetch('FAKE_HUERFANOS', '0|0|0|0')
    when /from contacts/
      ENV.fetch('FAKE_CONTACTOS', '0')
    else
      warn "SQL no imitada: #{sql}"
      exit 98
    end
  end
end
