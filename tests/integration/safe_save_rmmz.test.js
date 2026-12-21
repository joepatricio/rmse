/**
 * @jest-environment jsdom
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const pako = require('pako');
const rm_loader = require('../../js/rm_load.js');
const { build_sections } = require('../../js/renderer.js');

function decodeRmmzFile(filePath) {
	const binaryStr = fs.readFileSync(filePath, { encoding: 'utf-8' });
	const bytes = new Uint8Array(binaryStr.length);
	for (let i = 0; i < binaryStr.length; i++) {
		bytes[i] = binaryStr.charCodeAt(i);
	}
	return pako.inflate(bytes, { to: 'string' });
}

function buildFallbackFixtures() {
	const variablesData = new Array(661).fill(0);
	variablesData[1] = 5;
	variablesData[12] = 60;
	variablesData[15] = 3;

	const switchesData = new Array(481).fill(false);
	switchesData[1] = true;
	switchesData[12] = true;
	switchesData[32] = true;

	const saveJson = {
		party: {
			_gold: 10,
			_steps: 604,
			_actors: [1],
			_items: { 2: 3 },
			_weapons: {},
			_armors: {}
		},
		actors: {
			_data: [
				null,
				{
					_actorId: 1,
					_name: 'Hero',
					_classId: 1,
					_level: 1,
					_hp: 525,
					_mp: 29,
					_tp: 100,
					_exp: { 1: 150 },
					_paramPlus: [0, 0, 0, 0, 0, 0, 0, 0]
				}
			]
		},
		variables: { _data: variablesData },
		switches: { _data: switchesData }
	};

	const systemJson = {
		variables: Array.from({ length: 661 }, (_, i) => (i === 0 ? '' : `Var_${i}`)),
		switches: Array.from({ length: 481 }, (_, i) => (i === 0 ? '' : `Switch_${i}`))
	};

	return {
		saveStr: JSON.stringify(saveJson),
		systemStr: JSON.stringify(systemJson)
	};
}

function loadBackupOrFallbackFixtures() {
	const backupsDir = path.join(__dirname, '../..', '.rmse_backups');
	const savePath = path.join(backupsDir, 'test.rmmzsave');
	const systemPath = path.join(backupsDir, 'System.json');

	if (fs.existsSync(savePath) && fs.existsSync(systemPath)) {
		return {
			saveStr: decodeRmmzFile(savePath),
			systemStr: fs.readFileSync(systemPath, { encoding: 'utf-8' }),
			fromBackups: true
		};
	}

	return {
		...buildFallbackFixtures(),
		fromBackups: false
	};
}

function createTempRmmzGameDir(prefix, systemStr) {
	const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	const saveDir = path.join(gameDir, 'save');
	const dataDir = path.join(gameDir, 'data');
	const libsDir = path.join(gameDir, 'js', 'libs');

	fs.mkdirSync(saveDir, { recursive: true });
	fs.mkdirSync(dataDir, { recursive: true });
	fs.mkdirSync(libsDir, { recursive: true });

	fs.writeFileSync(path.join(gameDir, 'Game.exe'), '');
	fs.writeFileSync(path.join(dataDir, 'System.json'), systemStr);
	fs.writeFileSync(path.join(dataDir, 'Items.json'), '[]');
	fs.writeFileSync(path.join(dataDir, 'Armors.json'), '[]');
	fs.writeFileSync(path.join(dataDir, 'Weapons.json'), '[]');
	fs.writeFileSync(path.join(dataDir, 'Actors.json'), '[]');
	fs.writeFileSync(path.join(dataDir, 'Classes.json'), '[]');

	const pakoSource = path.join(__dirname, '../..', 'node_modules', 'pako');
	const pakoTarget = path.join(gameDir, 'node_modules', 'pako');
	fs.mkdirSync(path.dirname(pakoTarget), { recursive: true });
	fs.symlinkSync(pakoSource, pakoTarget, 'dir');
	fs.writeFileSync(path.join(libsDir, 'pako.min.js'), "module.exports = require('pako');");

	return { gameDir, saveDir };
}

function setItemInput(item, value) {
	item.input_elem.value = value;
	item.input_elem.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Safe-save RMMZ integration tests', () => {
	let fixtures;
	let logSpy;
	let warnSpy;

	beforeAll(() => {
		fixtures = loadBackupOrFallbackFixtures();
	});

	beforeEach(() => {
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
		warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		logSpy.mockRestore();
		warnSpy.mockRestore();
	});

	test('full test.rmmzsave + System.json round-trip without edits preserves JSON deeply', () => {
		const originalObj = JSON.parse(fixtures.saveStr);
		const saveObj = JSON.parse(fixtures.saveStr);

		const sections = build_sections(saveObj, { system: fixtures.systemStr });
		sections.forEach((s) => s.create_DOM());
		sections.forEach((s) => s.update_values());

		const varsSection = sections.find((s) => s.name === 'Variables');
		const switchesSection = sections.find((s) => s.name === 'Switches');

		expect(varsSection).toBeDefined();
		expect(switchesSection).toBeDefined();
		expect(varsSection.items.length).toBe(661);
		expect(switchesSection.items.length).toBe(481);

		if (fixtures.fromBackups) {
			expect(saveObj.variables._data.filter((v) => v === 0).length).toBe(568);
			expect(saveObj.switches._data.filter((v) => v === false).length).toBe(380);
		}

		expect(saveObj).toEqual(originalObj);
		expect(JSON.stringify(saveObj)).toBe(JSON.stringify(originalObj));
	});

	test('System.json index expansion without edits preserves truncated length, 0s, falses, and nulls', () => {
		const saveObj = JSON.parse(fixtures.saveStr);
		saveObj.variables._data = saveObj.variables._data.slice(0, 20);
		saveObj.switches._data = saveObj.switches._data.slice(0, 20);

		// Mix explicit null entries alongside existing 0 and false entries
		saveObj.variables._data[3] = null;
		saveObj.variables._data[7] = null;
		saveObj.switches._data[4] = null;
		saveObj.switches._data[8] = null;

		const expectedVars = [...saveObj.variables._data];
		const expectedSwitches = [...saveObj.switches._data];

		const sections = build_sections(saveObj, { system: fixtures.systemStr });
		sections.forEach((s) => s.create_DOM());

		const varsSection = sections.find((s) => s.name === 'Variables');
		const switchesSection = sections.find((s) => s.name === 'Switches');

		expect(varsSection.items.length).toBe(661);
		expect(switchesSection.items.length).toBe(481);

		// Verify unset / null / expanded inputs never display 'NaN' or 'nil'
		expect(varsSection.items[0].input_elem.value).toBe('0');
		expect(varsSection.items[3].input_elem.value).toBe('');
		expect(varsSection.items[25].input_elem.value).toBe('');
		expect(switchesSection.items[0].input_elem.value).toBe('false');
		expect(switchesSection.items[4].input_elem.value).toBe('');
		expect(switchesSection.items[25].input_elem.value).toBe('');

		// Save without any edits
		sections.forEach((s) => s.update_values());

		expect(saveObj.variables._data.length).toBe(20);
		expect(saveObj.switches._data.length).toBe(20);
		expect(saveObj.variables._data).toEqual(expectedVars);
		expect(saveObj.switches._data).toEqual(expectedSwitches);

		const serialized = JSON.stringify(saveObj);
		expect(serialized).not.toContain('"NaN"');
		expect(serialized).not.toContain('"nil"');
	});

	test('explicit edits on existing and expanded entries persist across MZ UTF-8 disk round-trip', async () => {
		const { gameDir, saveDir } = createTempRmmzGameDir('rmse_safe_save_', fixtures.systemStr);
		const saveFile = path.join(saveDir, 'test.rmmzsave');

		try {
			const seededObj = JSON.parse(fixtures.saveStr);
			seededObj.variables._data = seededObj.variables._data.slice(0, 20);
			seededObj.switches._data = seededObj.switches._data.slice(0, 20);

			// Seed explicit null entries alongside existing 0 / false entries
			seededObj.variables._data[3] = null;
			seededObj.variables._data[7] = null;
			seededObj.switches._data[4] = null;
			seededObj.switches._data[8] = null;

			await rm_loader.save(saveFile, JSON.stringify(seededObj), gameDir);

			// Load via rm_loader (real MZ UTF-8 decode + System.json context)
			const loaded = rm_loader.load(saveFile);
			const saveObj = JSON.parse(loaded.json_txt);

			const sections = build_sections(saveObj, loaded);
			sections.forEach((s) => s.create_DOM());

			const varsSection = sections.find((s) => s.name === 'Variables');
			const switchesSection = sections.find((s) => s.name === 'Switches');

			// Modify: existing variable (1), 0 variable (2), null variable (3), expanded variable (25)
			setItemInput(varsSection.items[1], '123');
			setItemInput(varsSection.items[2], '456');
			setItemInput(varsSection.items[3], 'hero_name');
			setItemInput(varsSection.items[25], '789');

			// Modify: false switch (2), expanded switch (22)
			setItemInput(switchesSection.items[2], 'true');
			setItemInput(switchesSection.items[22], 'true');

			sections.forEach((s) => s.update_values());

			const savedPath = await rm_loader.save(
				saveFile,
				JSON.stringify(saveObj),
				loaded.rm_root
			);
			expect(savedPath).toBe(saveFile);

			// Reload from disk via rm_loader and verify MZ UTF-8 decoding
			const reloaded = rm_loader.load(saveFile);
			const reloadedObj = JSON.parse(reloaded.json_txt);

			// Also verify raw file is valid MZ UTF-8 format
			const rawInflated = JSON.parse(decodeRmmzFile(saveFile));
			expect(rawInflated).toEqual(reloadedObj);

			// Edited variables persisted with exact types
			expect(reloadedObj.variables._data[1]).toBe(123);
			expect(reloadedObj.variables._data[2]).toBe(456);
			expect(reloadedObj.variables._data[3]).toBe('hero_name');
			expect(reloadedObj.variables._data[25]).toBe(789);
			expect(reloadedObj.variables._data.length).toBe(26);

			// Untouched 0, null, and intermediate sparse slots preserved
			expect(reloadedObj.variables._data[0]).toBe(0);
			expect(reloadedObj.variables._data[7]).toBeNull();
			expect(reloadedObj.variables._data[20]).toBeNull();
			expect(reloadedObj.variables._data[24]).toBeNull();

			// Edited switches persisted
			expect(reloadedObj.switches._data[2]).toBe(true);
			expect(reloadedObj.switches._data[22]).toBe(true);
			expect(reloadedObj.switches._data.length).toBe(23);

			// Untouched false, true, null, and intermediate sparse slots preserved
			expect(reloadedObj.switches._data[0]).toBe(false);
			expect(reloadedObj.switches._data[1]).toBe(true);
			expect(reloadedObj.switches._data[4]).toBeNull();
			expect(reloadedObj.switches._data[8]).toBeNull();
			expect(reloadedObj.switches._data[20]).toBeNull();
			expect(reloadedObj.switches._data[21]).toBeNull();
		} finally {
			if (fs.existsSync(gameDir)) {
				fs.rmSync(gameDir, { recursive: true, force: true });
			}
		}
	});
});
