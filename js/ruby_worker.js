(function () {
	'use strict';

	const DEFAULT_WASM_URL = '../node_modules/@ruby/3.4-wasm-wasi/dist/ruby+stdlib.wasm';

	if (typeof importScripts === 'function') {
		importScripts('../node_modules/@ruby/wasm-wasi/dist/browser.umd.js');
		importScripts('./ruby_marshal.js');
	}

	let host = null;
	let initPromise = null;

	function emitStatus(status) {
		if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
			self.postMessage({ type: 'status', status });
		}
	}

	async function compileWasmModule(options) {
		const opts = options || {};
		if (opts.wasmBytes) {
			const bytes =
				opts.wasmBytes instanceof Uint8Array
					? opts.wasmBytes
					: new Uint8Array(opts.wasmBytes);
			return WebAssembly.compile(bytes);
		}

		const wasmUrl = opts.wasmUrl || DEFAULT_WASM_URL;
		const response = await fetch(wasmUrl);
		if (!response.ok) {
			throw new Error(
				`Failed to fetch Ruby WASM (${response.status} ${response.statusText})`
			);
		}

		if (typeof WebAssembly.compileStreaming === 'function') {
			try {
				return await WebAssembly.compileStreaming(response.clone());
			} catch (_streamingErr) {
				// Fall back to ArrayBuffer compilation (e.g. file:// or missing application/wasm MIME)
			}
		}

		const buf = await response.arrayBuffer();
		return WebAssembly.compile(buf);
	}

	async function ensureInitialized(options) {
		if (host) {
			return host;
		}
		if (initPromise) {
			return initPromise;
		}

		initPromise = (async () => {
			try {
				const rubyWasm = globalThis['ruby-wasm-wasi'];
				if (!rubyWasm || typeof rubyWasm.DefaultRubyVM !== 'function') {
					throw new Error('DefaultRubyVM not available from @ruby/wasm-wasi');
				}
				const rubyMarshal = globalThis.RubyMarshal;
				if (!rubyMarshal || typeof rubyMarshal.createRubyMarshalHost !== 'function') {
					throw new Error('RubyMarshal not available from ruby_marshal.js');
				}

				emitStatus('loading_wasm');
				const wasmModule = await compileWasmModule(options);

				emitStatus('booting_vm');
				const { vm } = await rubyWasm.DefaultRubyVM(wasmModule, { consolePrint: false });
				host = rubyMarshal.createRubyMarshalHost(vm);

				emitStatus('ready');
				return host;
			} catch (err) {
				initPromise = null;
				throw err;
			}
		})();

		return initPromise;
	}

	async function decodeSave(uint8Array) {
		const activeHost = await ensureInitialized();
		return activeHost.decodeSave(uint8Array);
	}

	async function encodeSave(data) {
		const activeHost = await ensureInitialized();
		return activeHost.encodeSave(data);
	}

	async function disposeSession(sessionId) {
		if (!host) {
			return false;
		}
		return host.disposeSession(sessionId);
	}

	async function handleMessage(msg) {
		const { id, type, payload } = msg || {};

		if (type === 'init') {
			await ensureInitialized(payload || {});
			return { response: { id, ok: true, result: { ready: true } } };
		}

		if (type === 'decodeSave') {
			const bytes = payload && payload.bytes !== undefined ? payload.bytes : payload;
			const result = await decodeSave(bytes);
			return { response: { id, ok: true, result } };
		}

		if (type === 'encodeSave') {
			const encoded = await encodeSave(payload);
			const transferable =
				encoded.byteOffset === 0 && encoded.byteLength === encoded.buffer.byteLength
					? encoded
					: encoded.slice();
			return {
				response: { id, ok: true, result: transferable },
				transfer: [transferable.buffer]
			};
		}

		if (type === 'disposeSession') {
			const sessionId = payload && typeof payload === 'object' ? payload.sessionId : payload;
			const result = await disposeSession(sessionId);
			return { response: { id, ok: true, result } };
		}

		throw new Error(`Unknown ruby_worker message type: ${String(type)}`);
	}

	if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
		self.onmessage = async (event) => {
			const msg = event && event.data ? event.data : {};
			const { id } = msg;
			try {
				const { response, transfer } = await handleMessage(msg);
				if (transfer && transfer.length > 0) {
					self.postMessage(response, transfer);
				} else {
					self.postMessage(response);
				}
			} catch (err) {
				self.postMessage({
					id,
					ok: false,
					error: err && err.message ? err.message : String(err)
				});
			}
		};
	}

	if (typeof module === 'object' && typeof module.exports === 'object') {
		module.exports = {
			DEFAULT_WASM_URL,
			ensureInitialized,
			decodeSave,
			encodeSave,
			disposeSession,
			handleMessage
		};
	}
})();
