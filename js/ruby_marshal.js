(function (global, factory) {
	if (typeof module === 'object' && typeof module.exports === 'object') {
		module.exports = factory();
	} else {
		global.RubyMarshal = factory();
	}
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
	'use strict';

	const RUBY_MARSHAL_BOOTSTRAP = `
require 'json'
require 'stringio'

unless defined?(Game_Switches)
  class Game_Switches
    attr_accessor :data

    def initialize(data = [])
      @data = data
    end
  end
end

unless defined?(Game_Variables)
  class Game_Variables
    attr_accessor :data

    def initialize(data = [])
      @data = data
    end
  end
end

unless defined?(Table)
  class Table
    attr_accessor :dim, :xsize, :ysize, :zsize, :data

    def initialize(dim = 1, xsize = 0, ysize = 1, zsize = 1, data = nil)
      @dim = dim.to_i
      @xsize = xsize.to_i
      @ysize = ysize.to_i
      @zsize = zsize.to_i
      if data.nil?
        count = [@xsize, 0].max * (@dim >= 2 ? [@ysize, 1].max : 1) * (@dim >= 3 ? [@zsize, 1].max : 1)
        @data = Array.new(count, 0)
      else
        @data = data.map(&:to_i)
      end
    end

    def self._load(str)
      raw = str.b
      raise ArgumentError, "Invalid Table header byte size: #{raw.bytesize}" if raw.bytesize < 20

      dim, xsize, ysize, zsize, num_elements = raw.byteslice(0, 20).unpack('V5')
      expected = 20 + num_elements * 2
      unless raw.bytesize == expected
        raise ArgumentError, "Invalid Table byte size: expected #{expected}, got #{raw.bytesize}"
      end

      values = num_elements > 0 ? raw.byteslice(20, num_elements * 2).unpack('s<*') : []
      new(dim, xsize, ysize, zsize, values)
    end

    def _dump(_limit = 0)
      [@dim.to_i, @xsize.to_i, @ysize.to_i, @zsize.to_i, @data.length].pack('V5') +
        @data.map(&:to_i).pack('s<*')
    end
  end
end

unless defined?(Color)
  class Color
    attr_accessor :red, :green, :blue, :alpha

    def initialize(red = 0.0, green = 0.0, blue = 0.0, alpha = 255.0)
      @red = red.to_f
      @green = green.to_f
      @blue = blue.to_f
      @alpha = alpha.to_f
    end

    def self._load(str)
      raw = str.b
      unless raw.bytesize == 32
        raise ArgumentError, "Invalid Color byte size: expected 32, got #{raw.bytesize}"
      end

      r, g, b, a = raw.unpack('E4')
      new(r, g, b, a)
    end

    def _dump(_limit = 0)
      [@red.to_f, @green.to_f, @blue.to_f, @alpha.to_f].pack('E4')
    end
  end
end

unless defined?(Tone)
  class Tone
    attr_accessor :red, :green, :blue, :gray

    def initialize(red = 0.0, green = 0.0, blue = 0.0, gray = 0.0)
      @red = red.to_f
      @green = green.to_f
      @blue = blue.to_f
      @gray = gray.to_f
    end

    def self._load(str)
      raw = str.b
      unless raw.bytesize == 32
        raise ArgumentError, "Invalid Tone byte size: expected 32, got #{raw.bytesize}"
      end

      r, g, b, gr = raw.unpack('E4')
      new(r, g, b, gr)
    end

    def _dump(_limit = 0)
      [@red.to_f, @green.to_f, @blue.to_f, @gray.to_f].pack('E4')
    end
  end
end

module RMSE
  SESSIONS ||= {}
  @next_session_id ||= 0
  MAX_STUB_RETRIES = 512

  module_function

  def next_session_id
    @next_session_id += 1
  end

  def ensure_stub_class(const_path)
    parent = Object
    const_path.split('::').each do |segment|
      next if segment.empty?

      if parent.const_defined?(segment, false)
        parent = parent.const_get(segment, false)
      else
        klass = Class.new
        parent.const_set(segment, klass)
        parent = klass
      end
    end
    parent
  end

  def define_raw_userdef_loader(klass)
    klass.define_singleton_method(:_load) do |raw_str|
      inst = allocate
      inst.instance_variable_set(:@__raw_userdef__, raw_str.b)
      inst
    end
    unless klass.method_defined?(:_dump, false)
      klass.define_method(:_dump) do |_limit = 0|
        @__raw_userdef__ || ''.b
      end
    end
  end

  def safe_marshal_load_one(io)
    record_start = io.pos
    retries = 0

    loop do
      begin
        return Marshal.load(io)
      rescue ArgumentError => e
        match = e.message.match(/undefined class\\/module ([\\w:]+)/)
        raise unless match && retries < MAX_STUB_RETRIES

        retries += 1
        ensure_stub_class(match[1])
        io.seek(record_start)
      rescue TypeError => e
        match = e.message.match(/([\\w:]+)\\s+needs to have method [\\x60']_load[\\x60']/)
        raise unless match && retries < MAX_STUB_RETRIES

        retries += 1
        klass = ensure_stub_class(match[1])
        define_raw_userdef_loader(klass)
        io.seek(record_start)
      end
    end
  end

  def safe_marshal_load_all(raw_bytes)
    bytes = raw_bytes.b
    raise ArgumentError, 'Empty Marshal save payload' if bytes.empty?

    io = StringIO.new(bytes)
    io.set_encoding(Encoding::BINARY)
    records = []

    until io.eof?
      records << safe_marshal_load_one(io)
    end

    raise ArgumentError, 'Empty Marshal save payload' if records.empty?

    records
  end

  def json_safe_string(str)
    if str.encoding == Encoding::UTF_8 && str.valid_encoding?
      str.dup
    elsif str.encoding == Encoding::ASCII_8BIT
      str.dup.force_encoding(Encoding::UTF_8).encode(
        Encoding::UTF_8,
        invalid: :replace,
        undef: :replace,
        replace: "\\uFFFD"
      )
    else
      str.encode(
        Encoding::UTF_8,
        invalid: :replace,
        undef: :replace,
        replace: "\\uFFFD"
      )
    end
  rescue EncodingError
    str.b.force_encoding(Encoding::UTF_8).encode(
      Encoding::UTF_8,
      invalid: :replace,
      undef: :replace,
      replace: "\\uFFFD"
    )
  end

  def json_safe(val, seen = {})
    case val
    when NilClass, TrueClass, FalseClass, Integer
      val
    when Float
      val.finite? ? val : nil
    when String
      json_safe_string(val)
    when Symbol
      json_safe_string(val.to_s)
    when Array
      oid = val.object_id
      return [] if seen[oid]

      seen[oid] = true
      res = val.map { |elem| json_safe(elem, seen) }
      seen.delete(oid)
      res
    when Hash
      oid = val.object_id
      return {} if seen[oid]

      seen[oid] = true
      out = {}
      val.each do |k, v|
        out[json_safe_string(k.to_s)] = json_safe(v, seen)
      end
      seen.delete(oid)
      out
    else
      nil
    end
  end

  def deep_clone_json(val)
    JSON.parse(JSON.generate(val))
  end

  def class_tail(obj)
    obj.class.name.to_s.split('::').last
  end

  def collect_rgss_refs(records)
    refs = {
      switches: nil,
      variables: nil,
      party: nil,
      actors: nil,
      rgss_objects: []
    }
    visited = {}
    recorded_objects = {}

    walk = lambda do |node|
      return if node.nil? || node.is_a?(TrueClass) || node.is_a?(FalseClass) ||
                node.is_a?(Integer) || node.is_a?(Float) || node.is_a?(Symbol) ||
                node.is_a?(String)

      oid = node.object_id
      return if visited[oid]

      visited[oid] = true

      if node.is_a?(Game_Switches)
        refs[:switches] ||= node
        unless recorded_objects[oid]
          recorded_objects[oid] = true
          refs[:rgss_objects] << {
            '__ruby_class__' => 'Game_Switches',
            'data' => json_safe(node.data || [])
          }
        end
      elsif node.is_a?(Game_Variables)
        refs[:variables] ||= node
        unless recorded_objects[oid]
          recorded_objects[oid] = true
          refs[:rgss_objects] << {
            '__ruby_class__' => 'Game_Variables',
            'data' => json_safe(node.data || [])
          }
        end
      elsif node.is_a?(Table)
        unless recorded_objects[oid]
          recorded_objects[oid] = true
          refs[:rgss_objects] << {
            '__ruby_class__' => 'Table',
            'dim' => node.dim,
            'xsize' => node.xsize,
            'ysize' => node.ysize,
            'zsize' => node.zsize,
            'data' => node.data.dup
          }
        end
      elsif node.is_a?(Color)
        unless recorded_objects[oid]
          recorded_objects[oid] = true
          refs[:rgss_objects] << {
            '__ruby_class__' => 'Color',
            'red' => node.red,
            'green' => node.green,
            'blue' => node.blue,
            'alpha' => node.alpha
          }
        end
      elsif node.is_a?(Tone)
        unless recorded_objects[oid]
          recorded_objects[oid] = true
          refs[:rgss_objects] << {
            '__ruby_class__' => 'Tone',
            'red' => node.red,
            'green' => node.green,
            'blue' => node.blue,
            'gray' => node.gray
          }
        end
      else
        tail = class_tail(node)
        refs[:party] ||= node if tail == 'Game_Party'
        refs[:actors] ||= node if tail == 'Game_Actors'
      end

      case node
      when Array
        node.each { |item| walk.call(item) }
      when Hash
        node.each do |k, v|
          walk.call(k)
          walk.call(v)
        end
      else
        node.instance_variables.each do |ivar|
          walk.call(node.instance_variable_get(ivar))
        end
      end
    end

    records.each { |rec| walk.call(rec) }
    refs
  end

  def project_party(party_obj)
    return nil unless party_obj

    raw_actors = party_obj.instance_variable_get(:@actors)
    actor_ids = if raw_actors.is_a?(Array)
                  raw_actors.map do |a|
                    if a.is_a?(Integer)
                      a
                    else
                      a.instance_variable_get(:@actor_id) || a.instance_variable_get(:@id)
                    end
                  end.compact
                else
                  []
                end

    {
      '_gold' => party_obj.instance_variable_get(:@gold) || 0,
      '_steps' => party_obj.instance_variable_get(:@steps) || 0,
      '_actors' => actor_ids,
      '_items' => json_safe(party_obj.instance_variable_get(:@items) || {}),
      '_weapons' => json_safe(party_obj.instance_variable_get(:@weapons) || {}),
      '_armors' => json_safe(party_obj.instance_variable_get(:@armors) || {})
    }
  end

  def project_actors(actors_obj)
    return nil unless actors_obj

    raw_data = actors_obj.instance_variable_get(:@data)
    return { '_data' => [] } unless raw_data.is_a?(Array)

    projected = raw_data.map do |actor|
      if actor.nil?
        nil
      else
        actor_id = actor.instance_variable_get(:@actor_id) || actor.instance_variable_get(:@id) || 0
        class_id = actor.instance_variable_get(:@class_id) || 1
        raw_exp = actor.instance_variable_get(:@exp)
        exp_hash = if raw_exp.is_a?(Hash)
                     raw_exp.each_with_object({}) { |(k, v), h| h[json_safe_string(k.to_s)] = v }
                   elsif raw_exp.is_a?(Integer)
                     { class_id.to_s => raw_exp }
                   else
                     { class_id.to_s => 0 }
                   end

        raw_mp = actor.instance_variable_get(:@mp)
        raw_mp = actor.instance_variable_get(:@sp) if raw_mp.nil?
        raw_param_plus = actor.instance_variable_get(:@param_plus)
        param_plus = raw_param_plus.is_a?(Array) ? json_safe(raw_param_plus) : [0, 0, 0, 0, 0, 0, 0, 0]

        {
          '_actorId' => actor_id,
          '_name' => json_safe_string((actor.instance_variable_get(:@name) || '').to_s),
          '_classId' => class_id,
          '_level' => actor.instance_variable_get(:@level) || 1,
          '_hp' => actor.instance_variable_get(:@hp) || 0,
          '_mp' => raw_mp || 0,
          '_tp' => actor.instance_variable_get(:@tp) || 0,
          '_exp' => exp_hash,
          '_paramPlus' => param_plus
        }
      end
    end

    { '_data' => projected }
  end

  def decode_save_b64(b64)
    raw_bytes = b64.to_s.unpack1('m0')
    records = safe_marshal_load_all(raw_bytes)
    refs = collect_rgss_refs(records)

    switches_data = refs[:switches] ? json_safe(refs[:switches].data || []) : []
    variables_data = refs[:variables] ? json_safe(refs[:variables].data || []) : []
    party_proj = project_party(refs[:party])
    actors_proj = project_actors(refs[:actors])

    session_id = next_session_id
    SESSIONS[session_id] = {
      records: records,
      refs: refs,
      snapshot_switches: deep_clone_json(switches_data),
      snapshot_variables: deep_clone_json(variables_data),
      snapshot_party: party_proj ? deep_clone_json(party_proj) : nil,
      snapshot_actors: actors_proj ? deep_clone_json(actors_proj) : nil
    }

    result = {
      'rgss_session_id' => session_id,
      'rgss_record_count' => records.length,
      'switches' => { '_data' => switches_data },
      'variables' => { '_data' => variables_data },
      'rgss_objects' => refs[:rgss_objects]
    }
    result['party'] = party_proj if party_proj
    result['actors'] = actors_proj if actors_proj

    JSON.generate(result)
  end

  def patch_dirty_array(target_arr, new_arr, snapshot_arr)
    return unless target_arr.is_a?(Array) && new_arr.is_a?(Array)

    snap = snapshot_arr.is_a?(Array) ? snapshot_arr : []
    new_arr.each_with_index do |val, idx|
      if idx >= snap.length || val != snap[idx]
        target_arr[idx] = val
      end
    end
    if new_arr.length < snap.length && target_arr.length > new_arr.length
      target_arr.slice!(new_arr.length..-1)
    end
  end

  def patch_ruby_item_hash(target_hash, new_hash, snapshot_hash)
    return unless target_hash.is_a?(Hash) && new_hash.is_a?(Hash)

    snap = snapshot_hash.is_a?(Hash) ? snapshot_hash : {}
    return if new_hash == snap

    new_hash.each do |k, v|
      next if snap.key?(k) && snap[k] == v

      ruby_key = k =~ /\\A-?\\d+\\z/ ? k.to_i : k
      if target_hash.key?(ruby_key)
        target_hash[ruby_key] = v
      elsif target_hash.key?(k)
        target_hash[k] = v
      else
        target_hash[ruby_key] = v
      end
    end

    snap.each_key do |k|
      next if new_hash.key?(k)

      ruby_key = k =~ /\\A-?\\d+\\z/ ? k.to_i : k
      target_hash.delete(ruby_key)
      target_hash.delete(k)
    end
  end

  def patch_party(party_obj, new_party, snap_party)
    return unless party_obj && new_party.is_a?(Hash)

    snap = snap_party.is_a?(Hash) ? snap_party : {}
    if new_party.key?('_gold') && new_party['_gold'] != snap['_gold']
      party_obj.instance_variable_set(:@gold, new_party['_gold'])
    end
    if new_party.key?('_steps') && new_party['_steps'] != snap['_steps']
      party_obj.instance_variable_set(:@steps, new_party['_steps'])
    end
    if new_party['_items'].is_a?(Hash)
      patch_ruby_item_hash(
        party_obj.instance_variable_get(:@items),
        new_party['_items'],
        snap['_items']
      )
    end
    if new_party['_weapons'].is_a?(Hash)
      patch_ruby_item_hash(
        party_obj.instance_variable_get(:@weapons),
        new_party['_weapons'],
        snap['_weapons']
      )
    end
    if new_party['_armors'].is_a?(Hash)
      patch_ruby_item_hash(
        party_obj.instance_variable_get(:@armors),
        new_party['_armors'],
        snap['_armors']
      )
    end
  end

  def patch_actors(actors_obj, new_actors, snap_actors)
    return unless actors_obj && new_actors.is_a?(Hash)

    raw_list = actors_obj.instance_variable_get(:@data)
    new_list = new_actors['_data']
    snap_list = snap_actors.is_a?(Hash) ? snap_actors['_data'] : []
    return unless raw_list.is_a?(Array) && new_list.is_a?(Array)

    new_list.each_with_index do |new_actor, idx|
      actor = raw_list[idx]
      snap_actor = snap_list.is_a?(Array) ? snap_list[idx] : nil
      next unless actor && new_actor.is_a?(Hash) && snap_actor.is_a?(Hash)

      if new_actor['_hp'] != snap_actor['_hp']
        actor.instance_variable_set(:@hp, new_actor['_hp'])
      end
      if new_actor['_mp'] != snap_actor['_mp']
        if actor.instance_variable_defined?(:@mp)
          actor.instance_variable_set(:@mp, new_actor['_mp'])
        elsif actor.instance_variable_defined?(:@sp)
          actor.instance_variable_set(:@sp, new_actor['_mp'])
        else
          actor.instance_variable_set(:@mp, new_actor['_mp'])
        end
      end
      if new_actor['_tp'] != snap_actor['_tp'] && actor.instance_variable_defined?(:@tp)
        actor.instance_variable_set(:@tp, new_actor['_tp'])
      end
      if new_actor['_exp'].is_a?(Hash) && new_actor['_exp'] != snap_actor['_exp']
        raw_exp = actor.instance_variable_get(:@exp)
        class_id = (actor.instance_variable_get(:@class_id) || 1).to_s
        if raw_exp.is_a?(Integer)
          actor.instance_variable_set(:@exp, new_actor['_exp'][class_id].to_i)
        elsif raw_exp.is_a?(Hash)
          patch_ruby_item_hash(raw_exp, new_actor['_exp'], snap_actor['_exp'])
        end
      end
      if new_actor['_paramPlus'].is_a?(Array) && new_actor['_paramPlus'] != snap_actor['_paramPlus']
        target_params = actor.instance_variable_get(:@param_plus)
        if target_params.is_a?(Array)
          patch_dirty_array(target_params, new_actor['_paramPlus'], snap_actor['_paramPlus'])
        end
      end
    end
  end

  def build_from_descriptor(desc)
    return desc unless desc.is_a?(Hash) && desc['__ruby_class__']

    case desc['__ruby_class__']
    when 'Game_Switches'
      Game_Switches.new(desc['data'] || [])
    when 'Game_Variables'
      Game_Variables.new(desc['data'] || [])
    when 'Table'
      Table.new(desc['dim'] || 1, desc['xsize'] || 0, desc['ysize'] || 1, desc['zsize'] || 1, desc['data'])
    when 'Color'
      Color.new(desc['red'] || 0.0, desc['green'] || 0.0, desc['blue'] || 0.0, desc['alpha'] || 255.0)
    when 'Tone'
      Tone.new(desc['red'] || 0.0, desc['green'] || 0.0, desc['blue'] || 0.0, desc['gray'] || 0.0)
    else
      raise ArgumentError, "Unsupported Ruby class descriptor: #{desc['__ruby_class__']}"
    end
  end

  def encode_stateless_records(payload)
    if payload['__ruby_class__']
      return [build_from_descriptor(payload)]
    end

    if payload['records'].is_a?(Array)
      return payload['records'].map { |rec| build_from_descriptor(rec) }
    end

    records = []
    has_switches = payload.key?('switches') && payload['switches'].is_a?(Hash)
    has_variables = payload.key?('variables') && payload['variables'].is_a?(Hash)

    records << Game_Switches.new(payload['switches']['_data'] || []) if has_switches
    records << Game_Variables.new(payload['variables']['_data'] || []) if has_variables

    if payload['rgss_objects'].is_a?(Array)
      payload['rgss_objects'].each do |obj_desc|
        next unless obj_desc.is_a?(Hash) && obj_desc['__ruby_class__']
        next if has_switches && obj_desc['__ruby_class__'] == 'Game_Switches'
        next if has_variables && obj_desc['__ruby_class__'] == 'Game_Variables'

        records << build_from_descriptor(obj_desc)
      end
    end

    raise ArgumentError, 'No encodable RGSS records provided' if records.empty?

    records
  end

  def encode_save_b64(json_str)
    payload = JSON.parse(json_str.to_s)
    session_id = payload['rgss_session_id']
    session = session_id ? SESSIONS[session_id.to_i] : nil

    records = if session
                refs = session[:refs]
                if refs[:switches] && payload['switches'].is_a?(Hash)
                  patch_dirty_array(
                    refs[:switches].data,
                    payload['switches']['_data'],
                    session[:snapshot_switches]
                  )
                  session[:snapshot_switches] = deep_clone_json(
                    json_safe(refs[:switches].data || [])
                  )
                end
                if refs[:variables] && payload['variables'].is_a?(Hash)
                  patch_dirty_array(
                    refs[:variables].data,
                    payload['variables']['_data'],
                    session[:snapshot_variables]
                  )
                  session[:snapshot_variables] = deep_clone_json(
                    json_safe(refs[:variables].data || [])
                  )
                end
                if refs[:party] && payload['party'].is_a?(Hash)
                  patch_party(refs[:party], payload['party'], session[:snapshot_party])
                  party_proj = project_party(refs[:party])
                  session[:snapshot_party] = party_proj ? deep_clone_json(party_proj) : nil
                end
                if refs[:actors] && payload['actors'].is_a?(Hash)
                  patch_actors(refs[:actors], payload['actors'], session[:snapshot_actors])
                  actors_proj = project_actors(refs[:actors])
                  session[:snapshot_actors] = actors_proj ? deep_clone_json(actors_proj) : nil
                end
                session[:records]
              else
                encode_stateless_records(payload)
              end

    out_io = StringIO.new(''.b)
    out_io.set_encoding(Encoding::BINARY)
    records.each do |rec|
      Marshal.dump(rec, out_io)
    end
    [out_io.string].pack('m0')
  end

  def dispose_session(session_id)
    return false if session_id.nil?

    id_str = session_id.to_s.strip
    return false unless id_str =~ /\\A\\d+\\z/

    !SESSIONS.delete(id_str.to_i).nil?
  end
end
`;

	function toUint8Array(input) {
		if (input instanceof Uint8Array) {
			return input;
		}
		if (input instanceof ArrayBuffer) {
			return new Uint8Array(input);
		}
		if (ArrayBuffer.isView(input)) {
			return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
		}
		throw new TypeError('Expected Uint8Array or ArrayBuffer');
	}

	function uint8ArrayToBase64(bytes) {
		const view = toUint8Array(bytes);
		if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
			return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64');
		}
		const chunkSize = 0x8000;
		const chunks = [];
		for (let i = 0; i < view.length; i += chunkSize) {
			const slice = view.subarray(i, Math.min(i + chunkSize, view.length));
			chunks.push(String.fromCharCode.apply(null, slice));
		}
		return btoa(chunks.join(''));
	}

	function base64ToUint8Array(b64) {
		if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
			return new Uint8Array(Buffer.from(b64, 'base64'));
		}
		const binStr = atob(b64);
		const len = binStr.length;
		const out = new Uint8Array(len);
		for (let i = 0; i < len; i++) {
			out[i] = binStr.charCodeAt(i);
		}
		return out;
	}

	function createRubyMarshalHost(vm) {
		if (!vm || typeof vm.eval !== 'function') {
			throw new TypeError('createRubyMarshalHost requires a valid RubyVM instance');
		}

		vm.eval(RUBY_MARSHAL_BOOTSTRAP);

		function getRmseModule() {
			return vm.eval('RMSE');
		}

		return {
			async decodeSave(uint8Array) {
				const bytes = toUint8Array(uint8Array);
				if (bytes.byteLength === 0) {
					throw new Error('Empty Marshal save payload');
				}
				const b64 = uint8ArrayToBase64(bytes);
				const rmse = getRmseModule();
				const jsonStr = rmse.call('decode_save_b64', vm.wrap(b64)).toString();
				return JSON.parse(jsonStr);
			},

			async encodeSave(data) {
				if (!data || typeof data !== 'object') {
					throw new TypeError('encodeSave expects an object');
				}
				const jsonStr = JSON.stringify(data);
				const rmse = getRmseModule();
				const b64 = rmse.call('encode_save_b64', vm.wrap(jsonStr)).toString();
				return base64ToUint8Array(b64);
			},

			disposeSession(sessionId) {
				if (sessionId === null || sessionId === undefined) {
					return false;
				}
				const numericId = Number(sessionId);
				if (!Number.isFinite(numericId)) {
					return false;
				}
				const rmse = getRmseModule();
				return (
					rmse.call('dispose_session', vm.wrap(String(numericId))).toString() === 'true'
				);
			}
		};
	}

	return {
		RUBY_MARSHAL_BOOTSTRAP,
		createRubyMarshalHost,
		uint8ArrayToBase64,
		base64ToUint8Array
	};
});
