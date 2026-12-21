/**
 * @jest-environment jsdom
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const pako = require('pako');

const rm_loader = require('../../js/rm_load.js');
const renderer = require('../../js/renderer.js');
const { RubyWorkerClient, createRubyWorkerClient } = require('../../js/ruby_worker_client.js');

describe('RGSS format routing, renderer integration, and RubyWorkerClient RPC', () => {
	let tempRoot;

	beforeEach(() => {
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rmse-routing-'));
		document.body.innerHTML = `
			<div id="backup_ui"></div>
			<div id="receive_file"></div>
			<div id="manual_dir_controls"></div>
			<div id="content"></div>
			<div id="palette"></div>
			<p id="statustext"></p>
		`;
		window.ipc_bridge = {
			focus_window: jest.fn(),
			save_file: jest.fn((outfile, jsonStr, rmRoot, cb) => cb(outfile || '/out/file.json')),
			save_binary_file: jest.fn(async (outfile) => outfile || '/out/Save01.rvdata2'),
			basename: jest.fn(async (p) => path.basename(p)),
			get_backup_info: jest.fn(async () => [])
		};
		renderer.set_ruby_client(null);
	});

	afterEach(() => {
		renderer.set_ruby_client(null);
		if (tempRoot && fs.existsSync(tempRoot)) {
			fs.rmSync(tempRoot, { recursive: true, force: true });
		}
		jest.clearAllMocks();
	});

	describe('rm_load.js format routing and root detection', () => {
		test.each([
			['Save01.rxdata', true],
			['Save01.rvdata', true],
			['Save01.rvdata2', true],
			['SAVE01.RXDATA', true],
			['Save02.RVDATA', true],
			['Save03.RvData2', true],
			['file1.rpgsave', false],
			['file1.rmmzsave', false],
			['save.json', false],
			['', false],
			[null, false]
		])('is_rgss_file(%p) -> %p', (filePath, expected) => {
			expect(rm_loader.is_rgss_file(filePath)).toBe(expected);
			expect(renderer.is_rgss_path(filePath || '')).toBe(expected);
		});

		test.each([
			{ markerType: 'file', rel: 'Game.ini' },
			{ markerType: 'file', rel: path.join('Data', 'System.rxdata') },
			{ markerType: 'file', rel: path.join('Data', 'System.rvdata') },
			{ markerType: 'file', rel: path.join('Data', 'System.rvdata2') },
			{ markerType: 'file', rel: 'Game.exe' },
			{ markerType: 'file', rel: path.join('data', 'System.json') }
		])('get_rm_root detects root via $rel', ({ rel }) => {
			const gameDir = path.join(tempRoot, 'game');
			const markerPath = path.join(gameDir, rel);
			fs.mkdirSync(path.dirname(markerPath), { recursive: true });
			fs.writeFileSync(markerPath, 'marker');

			const saveFile = path.join(gameDir, 'Saves', 'Save01.rvdata2');
			fs.mkdirSync(path.dirname(saveFile), { recursive: true });

			expect(rm_loader.get_rm_root(saveFile)).toBe(gameDir);
		});

		test('routes .rxdata, .rvdata, .rvdata2 (and uppercase) to format: rgss without pako/lz-string', () => {
			const gameDir = path.join(tempRoot, 'rgss_game');
			fs.mkdirSync(path.join(gameDir, 'Data'), { recursive: true });
			fs.writeFileSync(path.join(gameDir, 'Game.ini'), '[Game]\nTitle=Test\n');

			const sampleBytes = new Uint8Array([0x04, 0x08, 0x30]);
			const extensions = ['.rxdata', '.rvdata', '.rvdata2', '.RXDATA', '.RvData2'];

			for (const ext of extensions) {
				const savePath = path.join(gameDir, `Save01${ext}`);
				fs.writeFileSync(savePath, sampleBytes);

				const loaded = rm_loader.load(savePath);
				expect(loaded.format).toBe('rgss');
				expect(loaded.savefile).toBe(savePath);
				expect(loaded.rm_root).toBe(gameDir);
				expect(loaded.raw_bytes).toBeInstanceOf(Uint8Array);
				expect(Array.from(loaded.raw_bytes)).toEqual([0x04, 0x08, 0x30]);
				expect(loaded.json_txt).toBeUndefined();
			}
		});

		test('keeps .rpgsave, .rmmzsave, and .json on existing JS codec path', () => {
			const mvRoot = path.join(tempRoot, 'mv_game');
			const libsDir = path.join(mvRoot, 'js', 'libs');
			const dataDir = path.join(mvRoot, 'data');
			fs.mkdirSync(libsDir, { recursive: true });
			fs.mkdirSync(dataDir, { recursive: true });
			fs.writeFileSync(path.join(mvRoot, 'Game.exe'), '');
			fs.writeFileSync(path.join(dataDir, 'System.json'), '{}');

			const projectPako = path.join(__dirname, '../../node_modules/pako');
			fs.writeFileSync(
				path.join(libsDir, 'pako.min.js'),
				`module.exports = require(${JSON.stringify(projectPako)});`
			);

			const saveObj = { party: { _gold: 420 } };
			const jsonStr = JSON.stringify(saveObj);
			const deflated = pako.deflate(jsonStr, { level: 1 });

			// .rpgsave (MV binary)
			const rpgsavePath = path.join(mvRoot, 'file1.rpgsave');
			fs.writeFileSync(rpgsavePath, Buffer.from(deflated));
			const mvLoaded = rm_loader.load(rpgsavePath);
			expect(mvLoaded.format).toBeUndefined();
			expect(JSON.parse(mvLoaded.json_txt)).toEqual(saveObj);

			// .rmmzsave (MZ UTF-8)
			let binStr = '';
			for (let i = 0; i < deflated.length; i++) {
				binStr += String.fromCharCode(deflated[i]);
			}
			const rmmzsavePath = path.join(mvRoot, 'file1.rmmzsave');
			fs.writeFileSync(rmmzsavePath, binStr, 'utf-8');
			const mzLoaded = rm_loader.load(rmmzsavePath);
			expect(mzLoaded.format).toBeUndefined();
			expect(JSON.parse(mzLoaded.json_txt)).toEqual(saveObj);

			// .json (null_codec)
			const jsonPath = path.join(mvRoot, 'file1.json');
			fs.writeFileSync(jsonPath, jsonStr, 'utf-8');
			const jsonLoaded = rm_loader.load(jsonPath);
			expect(jsonLoaded.format).toBeUndefined();
			expect(JSON.parse(jsonLoaded.json_txt)).toEqual(saveObj);

			// lz_codec fallback for .rpgsave when only www/js/libs/lz-string.js exists
			const lzRoot = path.join(tempRoot, 'lz_game');
			const lzLibDir = path.join(lzRoot, 'www', 'js', 'libs');
			fs.mkdirSync(lzLibDir, { recursive: true });
			fs.writeFileSync(path.join(lzRoot, 'Game'), '');
			fs.writeFileSync(
				path.join(lzLibDir, 'lz-string.js'),
				`module.exports = {
					decompressFromBase64: (s) => Buffer.from(s, 'base64').toString('utf-8'),
					compressToBase64: (s) => Buffer.from(s, 'utf-8').toString('base64')
				};`
			);
			const lzSavePath = path.join(lzRoot, 'file2.rpgsave');
			fs.writeFileSync(lzSavePath, Buffer.from(jsonStr, 'utf-8').toString('base64'));
			const lzLoaded = rm_loader.load(lzSavePath);
			expect(lzLoaded.format).toBeUndefined();
			expect(JSON.parse(lzLoaded.json_txt)).toEqual(saveObj);
		});
	});

	describe('renderer.js RGSS & JS routing and section rendering', () => {
		test('handle_file_load routes RGSS through rubyClient.decodeSave, renders Switches/Variables, and disposes previous session on reload', async () => {
			const mockClient = {
				decodeSave: jest
					.fn()
					.mockResolvedValueOnce({
						rgss_session_id: 101,
						switches: { _data: [null, true, false] },
						variables: { _data: [null, 0, 'hero'] }
					})
					.mockResolvedValueOnce({
						rgss_session_id: 102,
						switches: { _data: [null, false, true] },
						variables: { _data: [null, 5, 'mage'] }
					}),
				encodeSave: jest.fn(),
				disposeSession: jest.fn().mockResolvedValue(true)
			};

			const ctx1 = {
				savefile: '/game/Save01.rvdata2',
				rm_root: '/game',
				format: 'rgss',
				raw_bytes: new Uint8Array([0x04, 0x08, 0x30])
			};

			const fdata1 = await renderer.handle_file_load('Save01.rvdata2', ctx1, {
				rubyClient: mockClient
			});

			expect(mockClient.decodeSave).toHaveBeenCalledTimes(1);
			expect(fdata1.format).toBe('rgss');
			expect(fdata1.rgss_session_id).toBe(101);
			expect(document.getElementById('statustext').innerText).toBe('Loaded Save01.rvdata2');
			expect(window.ipc_bridge.focus_window).toHaveBeenCalledTimes(1);

			const headers = Array.from(document.querySelectorAll('#content .section-header')).map(
				(el) => el.textContent
			);
			expect(headers).toEqual(['Switches', 'Variables']);

			// Loading a second file disposes session 101
			await renderer.handle_file_load('Save02.rxdata', ctx1, { rubyClient: mockClient });
			expect(mockClient.disposeSession).toHaveBeenCalledWith(101);
		});

		test('handle_file_load surfaces decodeSave errors to statustext and calls restore_window_focus', async () => {
			const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
			const mockClient = {
				decodeSave: jest.fn().mockRejectedValue(new Error('Corrupted Marshal stream')),
				disposeSession: jest.fn()
			};

			const result = await renderer.handle_file_load(
				'Broken.rvdata2',
				{
					savefile: '/game/Broken.rvdata2',
					rm_root: '/game',
					format: 'rgss',
					raw_bytes: new Uint8Array([0xde, 0xad])
				},
				{ rubyClient: mockClient }
			);

			expect(result).toBeUndefined();
			expect(document.getElementById('statustext').innerText).toBe(
				'Error decoding RGSS save: Corrupted Marshal stream'
			);
			expect(window.ipc_bridge.focus_window).toHaveBeenCalledTimes(1);
			errorSpy.mockRestore();
		});

		test('handle_file_load never invokes rubyClient for .rpgsave, .rmmzsave, or .json', async () => {
			const mockClient = {
				decodeSave: jest.fn(),
				encodeSave: jest.fn(),
				disposeSession: jest.fn()
			};
			renderer.set_ruby_client(mockClient);

			for (const ext of ['.rpgsave', '.rmmzsave', '.json']) {
				const fdata = await renderer.handle_file_load(
					`file1${ext}`,
					{
						savefile: `/game/file1${ext}`,
						rm_root: '/game',
						json_txt: JSON.stringify({
							party: { _gold: 100, _steps: 5, _actors: [] },
							switches: { _data: [null, false] },
							variables: { _data: [null, 0] }
						})
					},
					{ rubyClient: mockClient }
				);
				expect(fdata.format).toBe('json');
			}

			expect(mockClient.decodeSave).not.toHaveBeenCalled();
		});

		test('build_sections renders Switches, 0/false/null variables without mutating null, and RGSS Game_Party/Game_Actors (VX Ace & XP/VX)', () => {
			const aceSave = {
				party: {
					_gold: 500,
					_steps: 42,
					_actors: [1],
					_items: { 1: 2 },
					_weapons: {},
					_armors: {}
				},
				actors: {
					_data: [
						null,
						{
							_actorId: 1,
							_name: 'Harold',
							_classId: 1,
							_level: 4,
							_hp: 100,
							_mp: 30,
							_tp: 10,
							_exp: { 1: 250 },
							_paramPlus: [0, 0, 5, 0, 0, 0, 0, 0]
						}
					]
				},
				switches: { _data: [null, true, false, null] },
				variables: { _data: [null, 0, false, null, 'hello'] }
			};

			const sections = renderer.build_sections(aceSave, {});
			const domRoot = document.getElementById('content');
			sections.forEach((s) => domRoot.appendChild(s.create_DOM()));

			const swSection = sections.find((s) => s.name === 'Switches');
			const varSection = sections.find((s) => s.name === 'Variables');
			expect(swSection.items).toHaveLength(4);
			expect(varSection.items).toHaveLength(5);

			// 0 and false render as '0' and 'false'; null renders as '' with unset placeholder
			expect(varSection.items[1].input_elem.value).toBe('0');
			expect(varSection.items[2].input_elem.value).toBe('false');
			expect(varSection.items[3].input_elem.value).toBe('');
			expect(varSection.items[3].input_elem.placeholder).toBe('unset');

			// Calling update_values without editing keeps null untouched (not NaN or 'nil')
			sections.forEach((s) => s.update_values());
			expect(aceSave.switches._data).toEqual([null, true, false, null]);
			expect(aceSave.variables._data).toEqual([null, 0, false, null, 'hello']);

			// XP/VX-shaped actor without _tp or _paramPlus and numeric _exp
			const xpSave = {
				party: { _gold: 100, _steps: 10, _actors: [1] },
				actors: {
					_data: [
						null,
						{
							_actorId: 1,
							_name: 'Aluxes',
							_classId: 1,
							_level: 2,
							_hp: 80,
							_mp: 20,
							_exp: 150
						}
					]
				}
			};
			expect(() => {
				const xpSections = renderer.build_sections(xpSave, {});
				xpSections.forEach((s) => {
					s.create_DOM();
					s.update_values();
				});
			}).not.toThrow();
		});

		test('handle_save routes RGSS / Save As / JSON cleanly without writing binary to .json', async () => {
			const encoded = new Uint8Array([0x04, 0x08, 0x30]);
			const mockClient = {
				encodeSave: jest.fn().mockResolvedValue(encoded)
			};

			const rgssData = { switches: { _data: [null, true] } };
			const rgssFdata = {
				savefile: '/game/Save01.rvdata2',
				filename: 'Save01.rvdata2',
				format: 'rgss'
			};

			// 1. Overwrite RGSS file
			const resOverwrite = await renderer.handle_save(
				'/game/Save01.rvdata2',
				rgssData,
				'/game',
				[],
				rgssFdata,
				{ rubyClient: mockClient }
			);
			expect(resOverwrite).toBe('/game/Save01.rvdata2');
			expect(mockClient.encodeSave).toHaveBeenCalledTimes(1);
			expect(window.ipc_bridge.save_binary_file).toHaveBeenCalledWith(
				'/game/Save01.rvdata2',
				encoded,
				'/game',
				{ defaultExt: '.rvdata2' }
			);
			expect(window.ipc_bridge.save_file).not.toHaveBeenCalled();

			// 2. Save as... (empty outfile) when current file is RGSS -> uses save_binary_file with defaultExt
			jest.clearAllMocks();
			await renderer.handle_save('', rgssData, '/game', [], rgssFdata, {
				rubyClient: mockClient
			});
			expect(mockClient.encodeSave).toHaveBeenCalledTimes(1);
			expect(window.ipc_bridge.save_binary_file).toHaveBeenCalledWith('', encoded, '/game', {
				defaultExt: '.rvdata2'
			});
			expect(window.ipc_bridge.save_file).not.toHaveBeenCalled();

			// 3. Save as... targeting explicit .json -> uses save_file (JSON), NEVER save_binary_file
			jest.clearAllMocks();
			const resJson = await renderer.handle_save(
				'/game/export.json',
				rgssData,
				'/game',
				[],
				rgssFdata,
				{ rubyClient: mockClient }
			);
			expect(resJson).toBe('/game/export.json');
			expect(mockClient.encodeSave).not.toHaveBeenCalled();
			expect(window.ipc_bridge.save_binary_file).not.toHaveBeenCalled();
			expect(window.ipc_bridge.save_file).toHaveBeenCalledWith(
				'/game/export.json',
				JSON.stringify(rgssData),
				'/game',
				expect.any(Function)
			);

			// 4. Non-RGSS save (.rmmzsave) never invokes rubyClient
			jest.clearAllMocks();
			await renderer.handle_save(
				'/game/file1.rmmzsave',
				rgssData,
				'/game',
				[],
				{ savefile: '/game/file1.rmmzsave', format: 'json' },
				{ rubyClient: mockClient }
			);
			expect(mockClient.encodeSave).not.toHaveBeenCalled();
			expect(window.ipc_bridge.save_file).toHaveBeenCalledTimes(1);
		});
	});

	describe('RubyWorkerClient RPC framing, single-flight init, and error handling', () => {
		function createMockWorkerHarness() {
			const workers = [];
			const factory = jest.fn((url) => {
				const sent = [];
				const w = {
					url,
					sent,
					onmessage: null,
					onerror: null,
					terminated: false,
					postMessage: jest.fn((msg, transfer) => {
						sent.push({ msg, transfer });
					}),
					terminate: jest.fn(() => {
						w.terminated = true;
					}),
					emitMessage(data) {
						if (w.onmessage) {
							w.onmessage({ data });
						}
					},
					emitError(errEvent) {
						if (w.onerror) {
							w.onerror(errEvent);
						}
					}
				};
				workers.push(w);
				return w;
			});
			return { workers, factory };
		}

		test('single-flight init, read_wasm_bytes transfer, status callbacks, and out-of-order correlation', async () => {
			const harness = createMockWorkerHarness();
			const wasmBuf = new Uint8Array([0x00, 0x61, 0x73, 0x6d]).buffer;
			const readWasmBytes = jest.fn(async () => wasmBuf);

			const client = createRubyWorkerClient({
				workerUrl: './js/ruby_worker.js',
				workerFactory: harness.factory,
				readWasmBytes
			});

			const statuses = [];
			const unsub = client.onStatus((s) => statuses.push(s));

			const p1 = client.decodeSave(new Uint8Array([1, 2]));
			const p2 = client.decodeSave(new Uint8Array([3, 4]));

			// Allow async _ensureInitialized microtasks to post 'init'
			await new Promise((r) => setTimeout(r, 0));

			expect(harness.factory).toHaveBeenCalledTimes(1);
			expect(readWasmBytes).toHaveBeenCalledTimes(1);

			const worker = harness.workers[0];
			expect(worker.sent).toHaveLength(1);
			expect(worker.sent[0].msg.type).toBe('init');
			expect(worker.sent[0].msg.payload.wasmBytes).toBe(wasmBuf);
			expect(worker.sent[0].transfer).toEqual([wasmBuf]);

			worker.emitMessage({ type: 'status', status: 'loading_wasm' });
			worker.emitMessage({ type: 'status', status: 'booting_vm' });
			worker.emitMessage({ type: 'status', status: 'ready' });
			expect(statuses).toEqual(['loading_wasm', 'booting_vm', 'ready']);
			unsub();

			// Resolve init -> both decodeSave calls should now be dispatched
			worker.emitMessage({ id: worker.sent[0].msg.id, ok: true, result: { ready: true } });
			await new Promise((r) => setTimeout(r, 0));

			expect(worker.sent).toHaveLength(3);
			const reqA = worker.sent[1].msg;
			const reqB = worker.sent[2].msg;
			expect(reqA.type).toBe('decodeSave');
			expect(reqB.type).toBe('decodeSave');

			// Respond out of order: reqB first, then reqA
			worker.emitMessage({ id: reqB.id, ok: true, result: { tag: 'B' } });
			worker.emitMessage({ id: reqA.id, ok: true, result: { tag: 'A' } });

			await expect(p1).resolves.toEqual({ tag: 'A' });
			await expect(p2).resolves.toEqual({ tag: 'B' });

			// encodeSave & disposeSession
			const pEnc = client.encodeSave({ switches: { _data: [] } });
			await new Promise((r) => setTimeout(r, 0));
			const reqEnc = worker.sent[3].msg;
			expect(reqEnc.type).toBe('encodeSave');
			const outBuf = new Uint8Array([0x04, 0x08]).buffer;
			worker.emitMessage({ id: reqEnc.id, ok: true, result: outBuf });
			await expect(pEnc).resolves.toEqual(new Uint8Array([0x04, 0x08]));

			const pDisp = client.disposeSession(42);
			await new Promise((r) => setTimeout(r, 0));
			const reqDisp = worker.sent[4].msg;
			expect(reqDisp).toMatchObject({ type: 'disposeSession', payload: { sessionId: 42 } });
			worker.emitMessage({ id: reqDisp.id, ok: true, result: true });
			await expect(pDisp).resolves.toBe(true);
		});

		test('propagates worker errors, worker.onerror, timeouts, and terminate()', async () => {
			const harness = createMockWorkerHarness();
			const client = new RubyWorkerClient({
				workerFactory: harness.factory,
				readWasmBytes: null,
				requestTimeoutMs: 40
			});

			// Uninitialized disposeSession returns false immediately
			await expect(client.disposeSession(1)).resolves.toBe(false);
			await expect(client.disposeSession(null)).resolves.toBe(false);

			// Init succeeds
			const pDecode = client.decodeSave(new Uint8Array([9, 9]));
			await new Promise((r) => setTimeout(r, 0));
			const worker = harness.workers[0];
			worker.emitMessage({ id: worker.sent[0].msg.id, ok: true, result: { ready: true } });
			await new Promise((r) => setTimeout(r, 0));

			// Error response from worker
			worker.emitMessage({ id: worker.sent[1].msg.id, ok: false, error: 'Bad Marshal data' });
			await expect(pDecode).rejects.toThrow('Bad Marshal data');

			// Timeout rejection
			const pTimeout = client.encodeSave({ test: true });
			await expect(pTimeout).rejects.toThrow(/timed out/);

			// worker.onerror rejects pending (use client without short timeout)
			const errClient = new RubyWorkerClient({
				workerFactory: harness.factory,
				readWasmBytes: null
			});
			const pErr = errClient.decodeSave(new Uint8Array([1]));
			await new Promise((r) => setTimeout(r, 0));
			const errWorker = harness.workers[1];
			errWorker.emitMessage({
				id: errWorker.sent[0].msg.id,
				ok: true,
				result: { ready: true }
			});
			await new Promise((r) => setTimeout(r, 0));
			errWorker.emitError({ message: 'Worker crashed' });
			await expect(pErr).rejects.toThrow('Worker crashed');

			// terminate rejects pending
			const pTerm = errClient.decodeSave(new Uint8Array([2]));
			await new Promise((r) => setTimeout(r, 0));
			const worker2 = harness.workers[2];
			worker2.emitMessage({ id: worker2.sent[0].msg.id, ok: true, result: { ready: true } });
			await new Promise((r) => setTimeout(r, 0));
			errClient.terminate();
			await expect(pTerm).rejects.toThrow('Ruby worker terminated');
			expect(worker2.terminated).toBe(true);
		});
	});
});
