(function (global, factory) {
	if (typeof module === 'object' && typeof module.exports === 'object') {
		module.exports = factory();
	} else {
		global.RubyWorkerClient = factory();
	}
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
	'use strict';

	const DEFAULT_WORKER_URL = './js/ruby_worker.js';

	function toUint8ArrayCopy(input) {
		if (input instanceof Uint8Array) {
			return new Uint8Array(input);
		}
		if (input instanceof ArrayBuffer) {
			return new Uint8Array(input.slice(0));
		}
		if (ArrayBuffer.isView(input)) {
			return new Uint8Array(
				input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
			);
		}
		throw new TypeError('decodeSave expects a Uint8Array or ArrayBuffer');
	}

	function toTransferableBuffer(wasmBytes) {
		if (wasmBytes instanceof ArrayBuffer) {
			return wasmBytes;
		}
		if (ArrayBuffer.isView(wasmBytes)) {
			if (
				wasmBytes.byteOffset === 0 &&
				wasmBytes.byteLength === wasmBytes.buffer.byteLength
			) {
				return wasmBytes.buffer;
			}
			return wasmBytes.buffer.slice(
				wasmBytes.byteOffset,
				wasmBytes.byteOffset + wasmBytes.byteLength
			);
		}
		return null;
	}

	function getDefaultReadWasmBytes() {
		if (
			typeof globalThis !== 'undefined' &&
			globalThis.window &&
			globalThis.window.ipc_bridge &&
			typeof globalThis.window.ipc_bridge.read_wasm_bytes === 'function'
		) {
			return () => globalThis.window.ipc_bridge.read_wasm_bytes();
		}
		if (
			typeof globalThis !== 'undefined' &&
			globalThis.ipc_bridge &&
			typeof globalThis.ipc_bridge.read_wasm_bytes === 'function'
		) {
			return () => globalThis.ipc_bridge.read_wasm_bytes();
		}
		return null;
	}

	class RubyWorkerClient {
		constructor(options = {}) {
			this._workerUrl = options.workerUrl || DEFAULT_WORKER_URL;
			this._wasmUrl = options.wasmUrl;
			this._workerFactory =
				typeof options.workerFactory === 'function'
					? options.workerFactory
					: (url) => {
							if (typeof Worker !== 'function') {
								throw new Error(
									'Web Worker API is not available in this environment'
								);
							}
							return new Worker(url);
						};
			this._readWasmBytes =
				options.readWasmBytes !== undefined
					? options.readWasmBytes
					: getDefaultReadWasmBytes();
			this._requestTimeoutMs = Number(options.requestTimeoutMs) || 0;

			this._worker = null;
			this._initPromise = null;
			this._ready = false;
			this._nextId = 1;
			this._pending = new Map();
			this._statusListeners = new Set();
		}

		onStatus(callback) {
			if (typeof callback !== 'function') {
				throw new TypeError('onStatus callback must be a function');
			}
			this._statusListeners.add(callback);
			return () => {
				this._statusListeners.delete(callback);
			};
		}

		_emitStatus(status) {
			for (const listener of this._statusListeners) {
				try {
					listener(status);
				} catch (_err) {
					// Ignore listener errors so worker messaging continues
				}
			}
		}

		_rejectAllPending(error) {
			for (const [id, entry] of this._pending.entries()) {
				this._pending.delete(id);
				if (entry.timer) {
					clearTimeout(entry.timer);
				}
				entry.reject(error);
			}
		}

		_attachWorkerHandlers(worker) {
			worker.onmessage = (event) => {
				const msg = event && event.data ? event.data : {};
				if (msg.type === 'status') {
					this._emitStatus(msg.status);
					return;
				}
				if (msg.id === undefined || !this._pending.has(msg.id)) {
					return;
				}
				const entry = this._pending.get(msg.id);
				this._pending.delete(msg.id);
				if (entry.timer) {
					clearTimeout(entry.timer);
				}
				if (msg.ok) {
					entry.resolve(msg.result);
				} else {
					entry.reject(new Error(msg.error || 'Ruby worker request failed'));
				}
			};

			worker.onerror = (event) => {
				const message =
					(event && event.message) ||
					(event && event.error && event.error.message) ||
					'Ruby worker encountered an unexpected error';
				const err = new Error(message);
				this._ready = false;
				this._initPromise = null;
				this._rejectAllPending(err);
			};
		}

		_postRequest(type, payload, transfer) {
			if (!this._worker) {
				return Promise.reject(new Error('Ruby worker is not initialized'));
			}

			const id = this._nextId++;
			return new Promise((resolve, reject) => {
				let timer = null;
				if (this._requestTimeoutMs > 0) {
					timer = setTimeout(() => {
						if (this._pending.has(id)) {
							this._pending.delete(id);
							reject(new Error(`Ruby worker request "${type}" timed out`));
						}
					}, this._requestTimeoutMs);
				}

				this._pending.set(id, { resolve, reject, timer });

				try {
					const message = { id, type, payload };
					if (transfer && transfer.length > 0) {
						this._worker.postMessage(message, transfer);
					} else {
						this._worker.postMessage(message);
					}
				} catch (err) {
					this._pending.delete(id);
					if (timer) {
						clearTimeout(timer);
					}
					reject(err);
				}
			});
		}

		async _ensureInitialized() {
			if (this._ready && this._worker) {
				return;
			}
			if (this._initPromise) {
				return this._initPromise;
			}

			this._initPromise = (async () => {
				try {
					const worker = this._workerFactory(this._workerUrl);
					this._worker = worker;
					this._attachWorkerHandlers(worker);

					const initPayload = {};
					const transfer = [];

					if (this._wasmUrl) {
						initPayload.wasmUrl = this._wasmUrl;
					}

					const readWasmFn =
						typeof this._readWasmBytes === 'function'
							? this._readWasmBytes
							: getDefaultReadWasmBytes();

					if (readWasmFn) {
						const rawWasm = await readWasmFn();
						const transferBuf = toTransferableBuffer(rawWasm);
						if (transferBuf) {
							initPayload.wasmBytes = transferBuf;
							transfer.push(transferBuf);
						}
					}

					await this._postRequest('init', initPayload, transfer);
					this._ready = true;
				} catch (err) {
					this._ready = false;
					this._initPromise = null;
					this._rejectAllPending(err);
					if (this._worker && typeof this._worker.terminate === 'function') {
						this._worker.terminate();
					}
					this._worker = null;
					throw err;
				}
			})();

			return this._initPromise;
		}

		async decodeSave(uint8Array) {
			const bytes = toUint8ArrayCopy(uint8Array);
			await this._ensureInitialized();
			return this._postRequest('decodeSave', bytes, [bytes.buffer]);
		}

		async encodeSave(data) {
			if (!data || typeof data !== 'object') {
				throw new TypeError('encodeSave expects an object');
			}
			await this._ensureInitialized();
			const result = await this._postRequest('encodeSave', data);
			if (result instanceof Uint8Array) {
				return result;
			}
			if (result instanceof ArrayBuffer) {
				return new Uint8Array(result);
			}
			if (ArrayBuffer.isView(result)) {
				return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
			}
			throw new Error('Unexpected encodeSave response payload from Ruby worker');
		}

		async disposeSession(sessionId) {
			if (sessionId === null || sessionId === undefined) {
				return false;
			}
			if (!this._worker && !this._initPromise) {
				return false;
			}
			await this._ensureInitialized();
			return this._postRequest('disposeSession', { sessionId });
		}

		terminate() {
			this._ready = false;
			this._initPromise = null;
			this._rejectAllPending(new Error('Ruby worker terminated'));
			if (this._worker && typeof this._worker.terminate === 'function') {
				this._worker.terminate();
			}
			this._worker = null;
		}
	}

	function createRubyWorkerClient(options) {
		return new RubyWorkerClient(options);
	}

	return {
		RubyWorkerClient,
		createRubyWorkerClient
	};
});
