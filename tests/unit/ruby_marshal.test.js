const fs = require('fs');
const { DefaultRubyVM } = require('@ruby/wasm-wasi/dist/node');
const wasmPath = require.resolve('@ruby/3.4-wasm-wasi/dist/ruby+stdlib.wasm');
const rubyMarshal = require('../../js/ruby_marshal');

describe('ruby_marshal (CRuby WASM Marshal v4.8)', () => {
	jest.setTimeout(60000);

	let wasmModule;
	let host;

	async function createFreshVm() {
		const { vm } = await DefaultRubyVM(wasmModule, { consolePrint: false });
		return vm;
	}

	async function dumpFromFreshRuby(rubyScript) {
		const vm = await createFreshVm();
		const b64 = vm
			.eval(
				`
require 'stringio'
${rubyScript}
`
			)
			.toString();
		return new Uint8Array(Buffer.from(b64, 'base64'));
	}

	async function verifyInFreshRuby(bytes, rubyVerificationScript) {
		const vm = await createFreshVm();
		const b64 = Buffer.from(bytes).toString('base64');
		const output = vm
			.eval(
				`
require 'json'
require 'stringio'
raw = ${JSON.stringify(b64)}.unpack1('m0')
${rubyVerificationScript}
`
			)
			.toString();
		return JSON.parse(output);
	}

	const RGSS_CLASS_DEFS = `
class Game_Switches
  attr_accessor :data
  def initialize(data = [])
    @data = data
  end
end

class Game_Variables
  attr_accessor :data
  def initialize(data = [])
    @data = data
  end
end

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
    dim, xsize, ysize, zsize, num_elements = raw.byteslice(0, 20).unpack('V5')
    values = num_elements > 0 ? raw.byteslice(20, num_elements * 2).unpack('s<*') : []
    new(dim, xsize, ysize, zsize, values)
  end

  def _dump(_limit = 0)
    [@dim, @xsize, @ysize, @zsize, @data.length].pack('V5') + @data.pack('s<*')
  end
end

class Color
  attr_accessor :red, :green, :blue, :alpha
  def initialize(r = 0.0, g = 0.0, b = 0.0, a = 255.0)
    @red = r.to_f
    @green = g.to_f
    @blue = b.to_f
    @alpha = a.to_f
  end

  def self._load(str)
    new(*str.b.unpack('E4'))
  end

  def _dump(_limit = 0)
    [@red, @green, @blue, @alpha].pack('E4')
  end
end

class Tone
  attr_accessor :red, :green, :blue, :gray
  def initialize(r = 0.0, g = 0.0, b = 0.0, gr = 0.0)
    @red = r.to_f
    @green = g.to_f
    @blue = b.to_f
    @gray = gr.to_f
  end

  def self._load(str)
    new(*str.b.unpack('E4'))
  end

  def _dump(_limit = 0)
    [@red, @green, @blue, @gray].pack('E4')
  end
end
`;

	beforeAll(async () => {
		const wasmBytes = fs.readFileSync(wasmPath);
		wasmModule = await WebAssembly.compile(wasmBytes);
		const vm = await createFreshVm();
		host = rubyMarshal.createRubyMarshalHost(vm);
	});

	test('decodes RGSS types, edits switches/variables safely, and preserves Table/Color/Tone & unedited objects bit-for-bit in fresh CRuby', async () => {
		const rawBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Game_System
  attr_accessor :save_count, :bgm, :version_id
  def initialize
    @save_count = 7
    @bgm = :battle_theme
    @version_id = 42
  end
end

class Game_SelfSwitches
  attr_accessor :data
  def initialize
    @data = { [1, 5, 'A'] => true, [2, 9, 'B'] => false }
  end
end

module CustomMod
  class ExtraState
    attr_accessor :tag, :flags
    def initialize
      @tag = 'dungeon_floor_3'
      @flags = { :boss_seen => true, :chest_ids => [10, 20] }
    end
  end
end

payload = {
  :system => Game_System.new,
  :switches => Game_Switches.new([nil, true, false, nil, true]),
  :variables => Game_Variables.new([nil, 0, 42, 'hero', nil]),
  :self_switches => Game_SelfSwitches.new,
  :table1d => Table.new(1, 4, 1, 1, [-32768, -1, 0, 32767]),
  :table2d => Table.new(2, 2, 3, 1, [10, -20, 30, -40, 50, -60]),
  :table3d => Table.new(3, 2, 2, 2, [1, 2, 3, 4, -5, -6, -7, 8]),
  :color => Color.new(255, 128.5, 0, 200),
  :tone => Tone.new(-20, 15.25, 0, 128),
  :extra => CustomMod::ExtraState.new
}
[Marshal.dump(payload)].pack('m0')
`);

		const decoded = await host.decodeSave(rawBytes);
		expect(decoded.rgss_record_count).toBe(1);
		expect(typeof decoded.rgss_session_id).toBe('number');
		expect(decoded.switches._data).toEqual([null, true, false, null, true]);
		expect(decoded.variables._data).toEqual([null, 0, 42, 'hero', null]);

		const tables = decoded.rgss_objects.filter((o) => o.__ruby_class__ === 'Table');
		expect(tables).toHaveLength(3);
		expect(tables[0]).toMatchObject({
			dim: 1,
			xsize: 4,
			ysize: 1,
			zsize: 1,
			data: [-32768, -1, 0, 32767]
		});
		expect(tables[1]).toMatchObject({
			dim: 2,
			xsize: 2,
			ysize: 3,
			zsize: 1,
			data: [10, -20, 30, -40, 50, -60]
		});
		expect(tables[2]).toMatchObject({
			dim: 3,
			xsize: 2,
			ysize: 2,
			zsize: 2,
			data: [1, 2, 3, 4, -5, -6, -7, 8]
		});

		const colorObj = decoded.rgss_objects.find((o) => o.__ruby_class__ === 'Color');
		expect(colorObj).toMatchObject({ red: 255, green: 128.5, blue: 0, alpha: 200 });

		const toneObj = decoded.rgss_objects.find((o) => o.__ruby_class__ === 'Tone');
		expect(toneObj).toMatchObject({ red: -20, green: 15.25, blue: 0, gray: 128 });

		// Modify one switch (false -> true at idx 2) and one variable (0 -> 999 at idx 1)
		decoded.switches._data[2] = true;
		decoded.variables._data[1] = 999;

		const encoded = await host.encodeSave(decoded);
		expect(encoded).toBeInstanceOf(Uint8Array);
		// Marshal v4.8 magic header
		expect(encoded[0]).toBe(0x04);
		expect(encoded[1]).toBe(0x08);

		const check = await verifyInFreshRuby(
			encoded,
			`
${RGSS_CLASS_DEFS}
class Game_System
  attr_accessor :save_count, :bgm, :version_id
end
class Game_SelfSwitches
  attr_accessor :data
end
module CustomMod
  class ExtraState
    attr_accessor :tag, :flags
  end
end

loaded = Marshal.load(raw)
expected_t1 = Table.new(1, 4, 1, 1, [-32768, -1, 0, 32767])._dump
expected_t2 = Table.new(2, 2, 3, 1, [10, -20, 30, -40, 50, -60])._dump
expected_t3 = Table.new(3, 2, 2, 2, [1, 2, 3, 4, -5, -6, -7, 8])._dump
expected_color = Color.new(255, 128.5, 0, 200)._dump
expected_tone = Tone.new(-20, 15.25, 0, 128)._dump

JSON.generate({
  switches: loaded[:switches].data,
  variables: loaded[:variables].data,
  system_save_count: loaded[:system].save_count,
  system_bgm_sym: loaded[:system].bgm == :battle_theme,
  system_version_id: loaded[:system].version_id,
  self_sw_a: loaded[:self_switches].data[[1, 5, 'A']],
  self_sw_b: loaded[:self_switches].data[[2, 9, 'B']],
  t1_match: loaded[:table1d].is_a?(Table) && loaded[:table1d]._dump == expected_t1,
  t2_match: loaded[:table2d].is_a?(Table) && loaded[:table2d]._dump == expected_t2,
  t3_match: loaded[:table3d].is_a?(Table) && loaded[:table3d]._dump == expected_t3,
  color_match: loaded[:color].is_a?(Color) && loaded[:color]._dump == expected_color,
  tone_match: loaded[:tone].is_a?(Tone) && loaded[:tone]._dump == expected_tone,
  extra_tag: loaded[:extra].tag,
  extra_boss_sym: loaded[:extra].flags[:boss_seen] == true,
  extra_chests: loaded[:extra].flags[:chest_ids]
})
`
		);

		expect(check.switches).toEqual([null, true, true, null, true]);
		expect(check.variables).toEqual([null, 999, 42, 'hero', null]);
		expect(check.system_save_count).toBe(7);
		expect(check.system_bgm_sym).toBe(true);
		expect(check.system_version_id).toBe(42);
		expect(check.self_sw_a).toBe(true);
		expect(check.self_sw_b).toBe(false);
		expect(check.t1_match).toBe(true);
		expect(check.t2_match).toBe(true);
		expect(check.t3_match).toBe(true);
		expect(check.color_match).toBe(true);
		expect(check.tone_match).toBe(true);
		expect(check.extra_tag).toBe('dungeon_floor_3');
		expect(check.extra_boss_sym).toBe(true);
		expect(check.extra_chests).toEqual([10, 20]);
	});

	test('preserves multi-record Marshal streams for VX Ace (2 records) and XP/VX (multi-record)', async () => {
		// VX Ace 2-record stream: header + contents hash
		const vxAceBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
io = StringIO.new(''.b)
Marshal.dump({ :characters => [['Actor1', 0]], :playtime_s => 321 }, io)
Marshal.dump({
  :switches => Game_Switches.new([nil, false, true]),
  :variables => Game_Variables.new([nil, 10, 20])
}, io)
[io.string].pack('m0')
`);

		const decodedVxAce = await host.decodeSave(vxAceBytes);
		expect(decodedVxAce.rgss_record_count).toBe(2);
		decodedVxAce.switches._data[1] = true;
		decodedVxAce.variables._data[2] = 777;
		const encodedVxAce = await host.encodeSave(decodedVxAce);

		const vxAceCheck = await verifyInFreshRuby(
			encodedVxAce,
			`
${RGSS_CLASS_DEFS}
io = StringIO.new(raw)
recs = []
recs << Marshal.load(io) until io.eof?
JSON.generate({
  count: recs.length,
  playtime: recs[0][:playtime_s],
  chars: recs[0][:characters],
  switches: recs[1][:switches].data,
  variables: recs[1][:variables].data
})
`
		);
		expect(vxAceCheck).toEqual({
			count: 2,
			playtime: 321,
			chars: [['Actor1', 0]],
			switches: [null, true, true],
			variables: [null, 10, 777]
		});

		// XP/VX sequential multi-record stream (5 records)
		const xpBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Game_System
  attr_accessor :map_bgm
  def initialize; @map_bgm = 'Field1'; end
end
io = StringIO.new(''.b)
Marshal.dump([['001-Fighter01', 0]], io)
Marshal.dump(4800, io)
Marshal.dump(Game_System.new, io)
Marshal.dump(Game_Switches.new([nil, true, false]), io)
Marshal.dump(Game_Variables.new([nil, 0, 55]), io)
[io.string].pack('m0')
`);

		const decodedXp = await host.decodeSave(xpBytes);
		expect(decodedXp.rgss_record_count).toBe(5);
		decodedXp.variables._data[1] = 123;
		const encodedXp = await host.encodeSave(decodedXp);

		const xpCheck = await verifyInFreshRuby(
			encodedXp,
			`
${RGSS_CLASS_DEFS}
class Game_System
  attr_accessor :map_bgm
end
io = StringIO.new(raw)
recs = []
recs << Marshal.load(io) until io.eof?
JSON.generate({
  count: recs.length,
  chars: recs[0],
  frame_count: recs[1],
  bgm: recs[2].map_bgm,
  switches: recs[3].data,
  variables: recs[4].data
})
`
		);
		expect(xpCheck).toEqual({
			count: 5,
			chars: [['001-Fighter01', 0]],
			frame_count: 4800,
			bgm: 'Field1',
			switches: [null, true, false],
			variables: [null, 123, 55]
		});
	});

	test('projects ASCII-8BIT non-UTF-8 strings safely without Encoding::GeneratorError and keeps raw bytes', async () => {
		const rawBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Game_System
  attr_accessor :raw_title
  def initialize
    @raw_title = "\\xFF\\xFE\\x80\\xC3\\x28".b
  end
end
Marshal.dump({
  :system => Game_System.new,
  :switches => Game_Switches.new([nil, false]),
  :variables => Game_Variables.new([nil, "\\x81\\x40\\xFF".b, 10])
})
.then { |d| [d].pack('m0') }
`);

		const decoded = await host.decodeSave(rawBytes);
		expect(typeof decoded.variables._data[1]).toBe('string');
		expect(decoded.variables._data[2]).toBe(10);

		// Edit only slot 2 so slot 1's raw ASCII-8BIT string remains untouched
		decoded.variables._data[2] = 99;
		const encoded = await host.encodeSave(decoded);

		const check = await verifyInFreshRuby(
			encoded,
			`
${RGSS_CLASS_DEFS}
class Game_System
  attr_accessor :raw_title
end
loaded = Marshal.load(raw)
JSON.generate({
  sys_bytes: loaded[:system].raw_title.bytes,
  sys_enc: loaded[:system].raw_title.encoding.name,
  var1_bytes: loaded[:variables].data[1].bytes,
  var1_enc: loaded[:variables].data[1].encoding.name,
  var2: loaded[:variables].data[2]
})
`
		);

		expect(check.sys_bytes).toEqual([0xff, 0xfe, 0x80, 0xc3, 0x28]);
		expect(check.sys_enc).toBe('ASCII-8BIT');
		expect(check.var1_bytes).toEqual([0x81, 0x40, 0xff]);
		expect(check.var1_enc).toBe('ASCII-8BIT');
		expect(check.var2).toBe(99);
	});

	test('preserves untouched non-JSON Ruby slots (Symbol, Hash) inside Game_Variables#@data', async () => {
		const rawBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
vars = Game_Variables.new([nil, :quest_started, { :nested => [1, 2], 'key' => :val }, 10, nil])
[Marshal.dump({ :variables => vars, :switches => Game_Switches.new([nil]) })].pack('m0')
`);

		const decoded = await host.decodeSave(rawBytes);
		decoded.variables._data[3] = 77;
		const encoded = await host.encodeSave(decoded);

		const check = await verifyInFreshRuby(
			encoded,
			`
${RGSS_CLASS_DEFS}
loaded = Marshal.load(raw)
v = loaded[:variables].data
JSON.generate({
  slot0_nil: v[0].nil?,
  slot1_sym: v[1].is_a?(Symbol) && v[1] == :quest_started,
  slot2_hash: v[2].is_a?(Hash) && v[2][:nested] == [1, 2] && v[2]['key'] == :val,
  slot3: v[3],
  slot4_nil: v[4].nil?
})
`
		);

		expect(check).toEqual({
			slot0_nil: true,
			slot1_sym: true,
			slot2_hash: true,
			slot3: 77,
			slot4_nil: true
		});
	});

	test('loads and round-trips unknown nested namespaces (Foo::Bar::Baz, Foo instance) and USERDEF (_dump/_load) classes', async () => {
		const rawBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Foo
  attr_accessor :root_val
  def initialize
    @root_val = 'root_class_instance'
  end
  class Bar
    class Baz
      attr_accessor :deep
      def initialize
        @deep = 404
      end
    end
  end
end

class PluginUserdef
  def initialize(raw)
    @raw = raw.b
  end
  def _dump(_limit = 0)
    @raw
  end
  def self._load(str)
    new(str)
  end
end

payload = {
  :switches => Game_Switches.new([nil, false]),
  :variables => Game_Variables.new([nil, 5]),
  :foo => Foo.new,
  :baz => Foo::Bar::Baz.new,
  :userdef => PluginUserdef.new("\\x01\\x02\\x00\\xFF\\x7F")
}
[Marshal.dump(payload)].pack('m0')
`);

		const decoded = await host.decodeSave(rawBytes);
		decoded.switches._data[1] = true;
		const encoded = await host.encodeSave(decoded);

		const check = await verifyInFreshRuby(
			encoded,
			`
${RGSS_CLASS_DEFS}
class Foo
  attr_accessor :root_val
  class Bar
    class Baz
      attr_accessor :deep
    end
  end
end
class PluginUserdef
  def initialize(raw)
    @raw = raw.b
  end
  def _dump(_limit = 0)
    @raw
  end
  def self._load(str)
    new(str)
  end
end

loaded = Marshal.load(raw)
JSON.generate({
  sw1: loaded[:switches].data[1],
  foo_val: loaded[:foo].root_val,
  baz_deep: loaded[:baz].deep,
  userdef_bytes: loaded[:userdef]._dump.bytes
})
`
		);

		expect(check).toEqual({
			sw1: true,
			foo_val: 'root_class_instance',
			baz_deep: 404,
			userdef_bytes: [0x01, 0x02, 0x00, 0xff, 0x7f]
		});
	});

	test('projects and patches VX Ace and XP/VX Game_Party and Game_Actors shapes', async () => {
		// VX Ace: @actors = [1], @exp = { 1 => 1500 }, @mp = 50, @tp = 25, @param_plus
		const vxAceBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Game_Actor
  def initialize
    @actor_id = 1
    @name = 'Harold'
    @class_id = 2
    @level = 5
    @hp = 120
    @mp = 50
    @tp = 25
    @exp = { 2 => 1500 }
    @param_plus = [10, 0, 5, 0, 0, 0, 0, 0]
  end
end
class Game_Actors
  def initialize(a); @data = [nil, a]; end
end
class Game_Party
  def initialize
    @gold = 500
    @steps = 120
    @actors = [1]
    @items = { 1 => 3 }
    @weapons = { 2 => 1 }
    @armors = { 4 => 2 }
  end
end
[Marshal.dump({ :party => Game_Party.new, :actors => Game_Actors.new(Game_Actor.new) })].pack('m0')
`);

		const decodedAce = await host.decodeSave(vxAceBytes);
		expect(decodedAce.party).toEqual({
			_gold: 500,
			_steps: 120,
			_actors: [1],
			_items: { 1: 3 },
			_weapons: { 2: 1 },
			_armors: { 4: 2 }
		});
		expect(decodedAce.actors._data[1]).toEqual({
			_actorId: 1,
			_name: 'Harold',
			_classId: 2,
			_level: 5,
			_hp: 120,
			_mp: 50,
			_tp: 25,
			_exp: { 2: 1500 },
			_paramPlus: [10, 0, 5, 0, 0, 0, 0, 0]
		});

		decodedAce.party._gold = 9999;
		decodedAce.party._items['1'] = 10;
		decodedAce.actors._data[1]._hp = 250;
		decodedAce.actors._data[1]._exp['2'] = 3000;
		decodedAce.actors._data[1]._paramPlus[2] = 20;

		const encodedAce = await host.encodeSave(decodedAce);
		const aceCheck = await verifyInFreshRuby(
			encodedAce,
			`
class Game_Actor
  attr_reader :hp, :exp, :param_plus
end
class Game_Actors
  attr_reader :data
end
class Game_Party
  attr_reader :gold, :items
end
loaded = Marshal.load(raw)
JSON.generate({
  gold: loaded[:party].gold,
  item1: loaded[:party].items[1],
  hp: loaded[:actors].data[1].hp,
  exp2: loaded[:actors].data[1].exp[2],
  atk_plus: loaded[:actors].data[1].param_plus[2]
})
`
		);
		expect(aceCheck).toEqual({ gold: 9999, item1: 10, hp: 250, exp2: 3000, atk_plus: 20 });

		// XP/VX: Game_Party#@actors holds Game_Actor instances, integer @exp, @sp instead of @mp
		const xpBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Game_Actor
  def initialize
    @id = 1
    @name = 'Aluxes'
    @class_id = 1
    @level = 3
    @hp = 80
    @sp = 40
    @exp = 800
  end
end
class Game_Actors
  def initialize(a); @data = [nil, a]; end
end
class Game_Party
  def initialize(a)
    @gold = 250
    @steps = 60
    @actors = [a]
    @items = { 3 => 2 }
    @weapons = {}
    @armors = {}
  end
end
actor = Game_Actor.new
[Marshal.dump([Game_Party.new(actor), Game_Actors.new(actor)])].pack('m0')
`);

		const decodedXp = await host.decodeSave(xpBytes);
		expect(decodedXp.party._actors).toEqual([1]);
		expect(decodedXp.actors._data[1]).toMatchObject({
			_actorId: 1,
			_name: 'Aluxes',
			_hp: 80,
			_mp: 40,
			_tp: 0,
			_exp: { 1: 800 }
		});

		decodedXp.actors._data[1]._mp = 90;
		decodedXp.actors._data[1]._exp['1'] = 1200;
		const encodedXp = await host.encodeSave(decodedXp);

		const xpCheck = await verifyInFreshRuby(
			encodedXp,
			`
class Game_Actor
  attr_reader :sp, :exp
end
class Game_Actors
  attr_reader :data
end
class Game_Party
  attr_reader :actors
end
loaded = Marshal.load(raw)
JSON.generate({
  sp: loaded[1].data[1].sp,
  exp_int: loaded[1].data[1].exp.is_a?(Integer),
  exp_val: loaded[1].data[1].exp,
  party_actor_sp: loaded[0].actors[0].sp
})
`
		);
		expect(xpCheck).toEqual({
			sp: 90,
			exp_int: true,
			exp_val: 1200,
			party_actor_sp: 90
		});
	});

	test('supports stateless encodeSave and disposeSession lifecycle', async () => {
		const statelessBytes = await host.encodeSave({
			switches: { _data: [null, true, false] },
			variables: { _data: [null, 42, 'text'] },
			rgss_objects: [
				{ __ruby_class__: 'Table', dim: 1, xsize: 3, ysize: 1, zsize: 1, data: [1, -2, 3] },
				{ __ruby_class__: 'Color', red: 10, green: 20, blue: 30, alpha: 255 },
				{ __ruby_class__: 'Tone', red: -5, green: 0, blue: 5, gray: 64 }
			]
		});

		const check = await verifyInFreshRuby(
			statelessBytes,
			`
${RGSS_CLASS_DEFS}
io = StringIO.new(raw)
recs = []
recs << Marshal.load(io) until io.eof?
JSON.generate({
  count: recs.length,
  sw: recs[0].data,
  vars: recs[1].data,
  table_data: recs[2].data,
  color_r: recs[3].red,
  tone_gray: recs[4].gray
})
`
		);
		expect(check).toEqual({
			count: 5,
			sw: [null, true, false],
			vars: [null, 42, 'text'],
			table_data: [1, -2, 3],
			color_r: 10,
			tone_gray: 64
		});

		// Session disposal
		const seedBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
[Marshal.dump(Game_Switches.new([nil, false]))].pack('m0')
`);
		const decoded = await host.decodeSave(seedBytes);
		expect(host.disposeSession(null)).toBe(false);
		expect(host.disposeSession('not-a-number')).toBe(false);
		expect(host.disposeSession(decoded.rgss_session_id)).toBe(true);
		expect(host.disposeSession(decoded.rgss_session_id)).toBe(false);
	});

	test('rejects empty, invalid-type, and corrupted/truncated Marshal payloads cleanly', async () => {
		await expect(host.decodeSave(new Uint8Array(0))).rejects.toThrow(
			/Empty Marshal save payload/
		);
		await expect(host.decodeSave('not-bytes')).rejects.toThrow(TypeError);
		await expect(host.decodeSave(new Uint8Array([0x04, 0x08, 0x5b, 0x0a]))).rejects.toThrow();
		await expect(host.decodeSave(new Uint8Array([0xde, 0xad, 0xbe, 0xef]))).rejects.toThrow();
	});

	test('allows editing and then reverting fields back to load-time values across multiple encodeSave calls in the same session', async () => {
		const rawBytes = await dumpFromFreshRuby(`
${RGSS_CLASS_DEFS}
class Game_Actor
  def initialize
    @actor_id = 1; @name = 'Harold'; @class_id = 1; @level = 5
    @hp = 100; @mp = 50; @tp = 10; @exp = { 1 => 200 }
    @param_plus = [0, 0, 0, 0, 0, 0, 0, 0]
  end
end
class Game_Actors
  def initialize; @data = [nil, Game_Actor.new]; end
end
class Game_Party
  def initialize
    @gold = 500; @steps = 10; @actors = [1]
    @items = { 1 => 3 }; @weapons = {}; @armors = {}
  end
end
[Marshal.dump({
  :switches => Game_Switches.new([nil, false, true]),
  :variables => Game_Variables.new([nil, 10, :quest_tag]),
  :party => Game_Party.new,
  :actors => Game_Actors.new
})].pack('m0')
`);

		const decoded = await host.decodeSave(rawBytes);

		// First save: mutate values
		decoded.switches._data[1] = true;
		decoded.variables._data[1] = 999;
		decoded.party._gold = 1234;
		decoded.party._items['1'] = 9;
		decoded.actors._data[1]._hp = 250;
		const firstSave = await host.encodeSave(decoded);

		const firstCheck = await verifyInFreshRuby(
			firstSave,
			`
${RGSS_CLASS_DEFS}
class Game_Actor; attr_reader :hp; end
class Game_Actors; attr_reader :data; end
class Game_Party; attr_reader :gold, :items; end
loaded = Marshal.load(raw)
JSON.generate({
  sw1: loaded[:switches].data[1],
  v1: loaded[:variables].data[1],
  v2_sym: loaded[:variables].data[2] == :quest_tag,
  gold: loaded[:party].gold,
  item1: loaded[:party].items[1],
  hp: loaded[:actors].data[1].hp
})
`
		);
		expect(firstCheck).toEqual({
			sw1: true,
			v1: 999,
			v2_sym: true,
			gold: 1234,
			item1: 9,
			hp: 250
		});

		// Second save in the same session: revert fields back to their initial load-time values
		decoded.switches._data[1] = false;
		decoded.variables._data[1] = 10;
		decoded.party._gold = 500;
		decoded.party._items['1'] = 3;
		decoded.actors._data[1]._hp = 100;
		const secondSave = await host.encodeSave(decoded);

		const secondCheck = await verifyInFreshRuby(
			secondSave,
			`
${RGSS_CLASS_DEFS}
class Game_Actor; attr_reader :hp; end
class Game_Actors; attr_reader :data; end
class Game_Party; attr_reader :gold, :items; end
loaded = Marshal.load(raw)
JSON.generate({
  sw1: loaded[:switches].data[1],
  v1: loaded[:variables].data[1],
  v2_sym: loaded[:variables].data[2] == :quest_tag,
  gold: loaded[:party].gold,
  item1: loaded[:party].items[1],
  hp: loaded[:actors].data[1].hp
})
`
		);
		expect(secondCheck).toEqual({
			sw1: false,
			v1: 10,
			v2_sym: true,
			gold: 500,
			item1: 3,
			hp: 100
		});

		expect(host.disposeSession(decoded.rgss_session_id)).toBe(true);
	});
});
