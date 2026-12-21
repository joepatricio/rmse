const fs = require('fs');
const os = require('os');
const path = require('path');
const { DefaultRubyVM } = require('@ruby/wasm-wasi/dist/node');
const wasmPath = require.resolve('@ruby/3.4-wasm-wasi/dist/ruby+stdlib.wasm');

const rm_loader = require('../../js/rm_load.js');
const rubyMarshal = require('../../js/ruby_marshal.js');

describe('RGSS end-to-end workflow (.rxdata, .rvdata, .rvdata2)', () => {
	jest.setTimeout(60000);

	let wasmModule;
	let rubyHost;
	let tempRoot;

	const RGSS_CLASSES = `
class Game_Switches
  attr_accessor :data
  def initialize(d = []); @data = d; end
end
class Game_Variables
  attr_accessor :data
  def initialize(d = []); @data = d; end
end
class Table
  attr_accessor :dim, :xsize, :ysize, :zsize, :data
  def initialize(dim = 1, xsize = 0, ysize = 1, zsize = 1, data = nil)
    @dim, @xsize, @ysize, @zsize = dim.to_i, xsize.to_i, ysize.to_i, zsize.to_i
    @data = data ? data.map(&:to_i) : []
  end
  def self._load(str)
    raw = str.b
    dim, x, y, z, n = raw.byteslice(0, 20).unpack('V5')
    vals = n > 0 ? raw.byteslice(20, n * 2).unpack('s<*') : []
    new(dim, x, y, z, vals)
  end
  def _dump(_limit = 0)
    [@dim, @xsize, @ysize, @zsize, @data.length].pack('V5') + @data.pack('s<*')
  end
end
class Color
  attr_accessor :red, :green, :blue, :alpha
  def initialize(r = 0.0, g = 0.0, b = 0.0, a = 255.0)
    @red, @green, @blue, @alpha = r.to_f, g.to_f, b.to_f, a.to_f
  end
  def self._load(str); new(*str.b.unpack('E4')); end
  def _dump(_limit = 0); [@red, @green, @blue, @alpha].pack('E4'); end
end
class Tone
  attr_accessor :red, :green, :blue, :gray
  def initialize(r = 0.0, g = 0.0, b = 0.0, gr = 0.0)
    @red, @green, @blue, @gray = r.to_f, g.to_f, b.to_f, gr.to_f
  end
  def self._load(str); new(*str.b.unpack('E4')); end
  def _dump(_limit = 0); [@red, @green, @blue, @gray].pack('E4'); end
end
class Game_System
  attr_accessor :save_count, :bgm_name
  def initialize(c = 1, bgm = 'Town1'); @save_count = c; @bgm_name = bgm; end
end
class Game_SelfSwitches
  attr_accessor :data
  def initialize; @data = { [3, 12, 'A'] => true }; end
end
class Game_Actor; end
class Game_Actors; end
class Game_Party; end
`;

	async function createFreshVm() {
		const { vm } = await DefaultRubyVM(wasmModule, { consolePrint: false });
		return vm;
	}

	async function buildSampleSaveBytes(kind) {
		const vm = await createFreshVm();
		const script =
			kind === 'rvdata2'
				? `
${RGSS_CLASSES}
class Game_Actor
  def initialize
    @actor_id = 1; @name = 'Harold'; @class_id = 1; @level = 4
    @hp = 110; @mp = 35; @tp = 15; @exp = { 1 => 300 }
    @param_plus = [0, 0, 2, 0, 0, 0, 0, 0]
  end
end
class Game_Actors; def initialize(a); @data = [nil, a]; end; end
class Game_Party
  def initialize; @gold = 750; @steps = 99; @actors = [1]; @items = { 1 => 2 }; @weapons = {}; @armors = {}; end
end
io = StringIO.new(''.b)
Marshal.dump({ :characters => [['Actor1', 0]], :playtime_s => 600 }, io)
Marshal.dump({
  :system => Game_System.new(5, 'Castle'),
  :switches => Game_Switches.new([nil, true, false, nil]),
  :variables => Game_Variables.new([nil, 0, 42, nil]),
  :self_switches => Game_SelfSwitches.new,
  :party => Game_Party.new,
  :actors => Game_Actors.new(Game_Actor.new),
  :map_table => Table.new(2, 2, 2, 1, [10, -20, 30, -40]),
  :screen_color => Color.new(12, 34, 56, 255),
  :screen_tone => Tone.new(-10, 5, 0, 32)
}, io)
[io.string].pack('m0')
`
				: `
${RGSS_CLASSES}
class Game_Actor
  def initialize
    @id = 1; @name = 'Aluxes'; @class_id = 1; @level = 3
    @hp = 90; @sp = 25; @exp = 210
  end
end
class Game_Actors; def initialize(a); @data = [nil, a]; end; end
class Game_Party
  def initialize(a); @gold = 400; @steps = 45; @actors = [a]; @items = { 2 => 1 }; @weapons = {}; @armors = {}; end
end
actor = Game_Actor.new
io = StringIO.new(''.b)
Marshal.dump([['001-Fighter01', 0]], io)
Marshal.dump(Game_System.new(3, 'Field1'), io)
Marshal.dump(Game_Switches.new([nil, true, false, nil]), io)
Marshal.dump(Game_Variables.new([nil, 0, 42, nil]), io)
Marshal.dump(Game_SelfSwitches.new, io)
Marshal.dump(Game_Party.new(actor), io)
Marshal.dump(Game_Actors.new(actor), io)
Marshal.dump(Table.new(2, 2, 2, 1, [10, -20, 30, -40]), io)
Marshal.dump(Color.new(12, 34, 56, 255), io)
Marshal.dump(Tone.new(-10, 5, 0, 32), io)
[io.string].pack('m0')
`;

		const b64 = vm.eval(`require 'stringio'\n${script}`).toString();
		return new Uint8Array(Buffer.from(b64, 'base64'));
	}

	async function inspectSavedBytesInFreshRuby(bytes, kind) {
		const vm = await createFreshVm();
		const b64 = Buffer.from(bytes).toString('base64');
		const checkScript =
			kind === 'rvdata2'
				? `
io = StringIO.new(raw)
recs = []
recs << Marshal.load(io) until io.eof?
contents = recs[1]
JSON.generate({
  record_count: recs.length,
  switches: contents[:switches].data,
  variables: contents[:variables].data,
  gold: contents[:party].instance_variable_get(:@gold),
  system_bgm: contents[:system].bgm_name,
  self_sw: contents[:self_switches].data[[3, 12, 'A']],
  table_ok: contents[:map_table]._dump == Table.new(2, 2, 2, 1, [10, -20, 30, -40])._dump,
  color_ok: contents[:screen_color]._dump == Color.new(12, 34, 56, 255)._dump,
  tone_ok: contents[:screen_tone]._dump == Tone.new(-10, 5, 0, 32)._dump
})
`
				: `
io = StringIO.new(raw)
recs = []
recs << Marshal.load(io) until io.eof?
JSON.generate({
  record_count: recs.length,
  switches: recs[2].data,
  variables: recs[3].data,
  gold: recs[5].instance_variable_get(:@gold),
  system_bgm: recs[1].bgm_name,
  self_sw: recs[4].data[[3, 12, 'A']],
  table_ok: recs[7]._dump == Table.new(2, 2, 2, 1, [10, -20, 30, -40])._dump,
  color_ok: recs[8]._dump == Color.new(12, 34, 56, 255)._dump,
  tone_ok: recs[9]._dump == Tone.new(-10, 5, 0, 32)._dump
})
`;
		const out = vm
			.eval(
				`
require 'json'
require 'stringio'
${RGSS_CLASSES}
raw = ${JSON.stringify(b64)}.unpack1('m0')
${checkScript}
`
			)
			.toString();
		return JSON.parse(out);
	}

	beforeAll(async () => {
		wasmModule = await WebAssembly.compile(fs.readFileSync(wasmPath));
		const vm = await createFreshVm();
		rubyHost = rubyMarshal.createRubyMarshalHost(vm);
	});

	beforeEach(() => {
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rmse-rgss-e2e-'));
	});

	afterEach(() => {
		if (tempRoot && fs.existsSync(tempRoot)) {
			fs.rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	test.each([
		{ ext: 'rxdata', systemFile: 'System.rxdata', saveName: 'Save1.rxdata' },
		{ ext: 'rvdata', systemFile: 'System.rvdata', saveName: 'Save01.rvdata' },
		{ ext: 'rvdata2', systemFile: 'System.rvdata2', saveName: 'Save01.rvdata2' }
	])(
		'full load -> decode -> edit -> encode -> save_binary (with backup) -> reload cycle for .$ext',
		async ({ ext, systemFile, saveName }) => {
			const gameDir = path.join(tempRoot, `game_${ext}`);
			const dataDir = path.join(gameDir, 'Data');
			fs.mkdirSync(dataDir, { recursive: true });
			fs.writeFileSync(path.join(gameDir, 'Game.ini'), '[Game]\nTitle=RGSS Test\n');
			fs.writeFileSync(path.join(dataDir, systemFile), 'stub-system');

			const savePath = path.join(gameDir, saveName);
			const originalBytes = await buildSampleSaveBytes(ext);
			fs.writeFileSync(savePath, originalBytes);

			// 1. Load via rm_loader
			const loaded = rm_loader.load(savePath);
			expect(loaded.format).toBe('rgss');
			expect(loaded.rm_root).toBe(gameDir);
			expect(loaded.raw_bytes).toBeInstanceOf(Uint8Array);

			// 2. Decode via Ruby.wasm
			const decoded = await rubyHost.decodeSave(loaded.raw_bytes);
			expect(decoded.switches._data).toEqual([null, true, false, null]);
			expect(decoded.variables._data).toEqual([null, 0, 42, null]);
			expect(decoded.party._actors).toEqual([1]);

			// 3. Edit switch index 2 (false -> true) & variable index 1 (0 -> 1337) & party gold
			decoded.switches._data[2] = true;
			decoded.variables._data[1] = 1337;
			decoded.party._gold = 8888;

			// 4. Encode via Ruby.wasm
			const encodedBytes = await rubyHost.encodeSave(decoded);
			expect(encodedBytes).toBeInstanceOf(Uint8Array);

			// 5. Save binary via rm_loader (verifying .rmse_backups creation)
			const savedPath = await rm_loader.save_binary(savePath, encodedBytes, loaded.rm_root);
			expect(savedPath).toBe(savePath);

			const backups = await rm_loader.backup.get_backups(savePath);
			expect(backups).toHaveLength(1);
			expect(backups[0]).toContain('.rmse_backups');
			expect(Buffer.compare(fs.readFileSync(backups[0]), Buffer.from(originalBytes))).toBe(0);

			// 6. Reload & re-decode via rm_loader + Ruby.wasm
			const reloaded = rm_loader.load(savePath);
			expect(reloaded.format).toBe('rgss');
			const reDecoded = await rubyHost.decodeSave(reloaded.raw_bytes);
			expect(reDecoded.switches._data).toEqual([null, true, true, null]);
			expect(reDecoded.variables._data).toEqual([null, 1337, 42, null]);
			expect(reDecoded.party._gold).toBe(8888);

			// 7. Verify untouched Table, Color, Tone, Game_System, Game_SelfSwitches in fresh CRuby VM
			const freshCheck = await inspectSavedBytesInFreshRuby(fs.readFileSync(savePath), ext);
			expect(freshCheck).toEqual({
				record_count: ext === 'rvdata2' ? 2 : 10,
				switches: [null, true, true, null],
				variables: [null, 1337, 42, null],
				gold: 8888,
				system_bgm: ext === 'rvdata2' ? 'Castle' : 'Field1',
				self_sw: true,
				table_ok: true,
				color_ok: true,
				tone_ok: true
			});

			expect(rubyHost.disposeSession(decoded.rgss_session_id)).toBe(true);
			expect(rubyHost.disposeSession(reDecoded.rgss_session_id)).toBe(true);
		}
	);
});
