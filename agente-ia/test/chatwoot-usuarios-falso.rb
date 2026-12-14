# Chatwoot v4.17.1 FALSO, en Ruby, para ejecutar con el ruby local el código
# que configurar-chatwoot.sh manda a `rails runner -` (usuarios técnicos, H4 y
# ). Lo carga el `docker` falso de configurar-chatwoot.test.ts con
# `ruby -r <este archivo> -`. Solo lo que ese código usa, con la semántica de
# Chatwoot que importa (leída en el clon v4.17.1):
#  · User.from_email busca por correo en minúsculas (app/models/user.rb:173-175);
#  · al crear un User se crea su AccessToken (AccessTokenable, after_create);
#  · al crear un AccountUser se crean sus NotificationSetting con avisos
#    encendidos (account_user.rb:39, after_create_commit);
#  · Inbox#add_members / #remove_members (app/models/inbox.rb:95-106).
# Estado en el JSON de FAKE_DB; una excepción dentro de la transacción la deshace.
require 'json'

ARCHIVO_DB = ENV.fetch('FAKE_DB')
DB = JSON.parse(File.read(ARCHIVO_DB))
%w[accounts users account_users inbox_members agent_bot_inboxes team_members notification_settings].each { |t| DB[t] ||= [] }
at_exit { File.write(ARCHIVO_DB, JSON.pretty_generate(DB)) if $!.nil? || $!.is_a?(SystemExit) && $!.success? }

def coincide?(fila, condiciones)
  condiciones.all? do |k, v|
    valores = (v.is_a?(Array) ? v : [v]).map(&:to_s)
    valores.include?(fila[k.to_s].to_s)
  end
end

class Relacion
  def initialize(tabla, condiciones)
    @tabla = tabla
    @filas = DB[tabla].select { |f| coincide?(f, condiciones) }
  end

  def pluck(campo)
    @filas.map { |f| f[campo.to_s] }
  end

  def destroy_all
    DB[@tabla].reject! { |f| @filas.include?(f) }
    @filas
  end

  def update_all(valores)
    @filas.each { |f| valores.each { |k, v| f[k.to_s] = v } }
    @filas.size
  end
end

module ActiveRecord
  class RecordNotFound < StandardError; end

  class Base
    def self.transaction
      copia = Marshal.load(Marshal.dump(DB))
      begin
        yield
      rescue StandardError
        DB.replace(copia)
        raise
      end
    end
  end
end

class Account
  attr_reader :id

  def self.find(id)
    fila = DB['accounts'].find { |a| a['id'] == id }
    raise ActiveRecord::RecordNotFound, "Account #{id}" unless fila

    new(fila)
  end

  def initialize(fila)
    @fila = fila
    @id = fila['id']
  end

  def inboxes
    Lista.new(@fila['inboxes'])
  end

  def teams
    Lista.new(@fila['teams'])
  end

  class Lista
    def initialize(ids)
      @ids = ids
    end

    def pluck(_campo)
      @ids.dup
    end
  end
end

class AgentBotInbox
  def self.where(condiciones)
    Relacion.new('agent_bot_inboxes', condiciones)
  end
end

class InboxMember
  def self.where(condiciones)
    Relacion.new('inbox_members', condiciones)
  end
end

class TeamMember
  def self.where(condiciones)
    Relacion.new('team_members', condiciones)
  end
end

class NotificationSetting
  def self.where(condiciones)
    Relacion.new('notification_settings', condiciones)
  end
end

class Inbox
  def self.find(id)
    raise ActiveRecord::RecordNotFound, "Inbox #{id}" unless DB['accounts'].any? { |a| a['inboxes'].include?(id) }

    new(id)
  end

  def initialize(id)
    @id = id
  end

  def add_members(ids)
    ids.each { |u| DB['inbox_members'] << { 'user_id' => u, 'inbox_id' => @id } }
  end

  def remove_members(ids)
    DB['inbox_members'].reject! { |f| f['inbox_id'] == @id && ids.include?(f['user_id']) }
  end
end

class TokenFalso
  attr_reader :token

  def initialize(token)
    @token = token
  end
end

class User
  attr_reader :id, :email
  attr_accessor :name

  def self.from_email(email)
    fila = DB['users'].find { |u| u['email'] == email.to_s.downcase }
    fila && new(fila)
  end

  def initialize(fila)
    if fila.key?('id')
      @fila = fila
      @id = fila['id']
      @email = fila['email']
      @name = fila['name']
    else
      @nuevo = fila
      @email = fila[:email]
      @name = fila[:name]
      raise 'contraseña sin confirmar' unless fila[:password] == fila[:password_confirmation]
      raise 'contraseña débil' unless fila[:password].to_s.length >= 8 && fila[:password] =~ /[A-Z]/ && fila[:password] =~ /[a-z]/ && fila[:password] =~ /\d/ && fila[:password] =~ /[^A-Za-z0-9]/
    end
  end

  def skip_confirmation!
    @confirmado = true
  end

  def save!
    raise 'ya guardado' if @fila

    @id = (DB['users'].map { |u| u['id'] }.max || 0) + 1
    @fila = { 'id' => @id, 'email' => @email.downcase, 'name' => @name, 'confirmed' => @confirmado == true, 'token' => nil }
    DB['users'] << @fila
    create_access_token
  end

  def update!(cambios)
    cambios.each { |k, v| @fila[k.to_s] = v }
    @name = @fila['name']
  end

  def access_token
    @fila['token'] && TokenFalso.new(@fila['token'])
  end

  def create_access_token
    @fila['token'] = "tok#{@id}#{'x' * 20}"
  end

  def reload
    self.class.from_email(@email)
  end
end

class AccountUser
  attr_accessor :role, :availability, :auto_offline

  def self.find_or_initialize_by(account_id:, user_id:)
    fila = DB['account_users'].find { |f| f['account_id'] == account_id && f['user_id'] == user_id }
    new(account_id, user_id, fila)
  end

  def initialize(account_id, user_id, fila)
    @account_id = account_id
    @user_id = user_id
    @fila = fila
    @role = fila && fila['role']
    @availability = fila && fila['availability']
    @auto_offline = fila && fila['auto_offline']
  end

  def new_record?
    @fila.nil?
  end

  def save!
    nuevo = @fila.nil?
    @fila ||= { 'account_id' => @account_id, 'user_id' => @user_id }.tap { |f| DB['account_users'] << f }
    @fila['role'] = @role.to_s
    @fila['availability'] = @availability.to_s
    @fila['auto_offline'] = @auto_offline
    return unless nuevo

    DB['notification_settings'] << { 'account_id' => @account_id, 'user_id' => @user_id, 'email_flags' => 7, 'push_flags' => 7 }
  end
end
