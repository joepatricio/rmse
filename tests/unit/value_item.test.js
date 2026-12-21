/**
 * @jest-environment jsdom
 */

const { value_item } = require('../../js/renderer.js');

describe('value_item unit tests', () => {
	let warnSpy;

	beforeEach(() => {
		warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	function createMountedItem(owner, field, label, options) {
		const item = new value_item(owner, field, label, options);
		const dom = item.create_DOM();
		return { item, dom, input: item.input_elem };
	}

	function setInput(input, val) {
		input.value = val;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}

	describe('unset representation and non-mutation on construction', () => {
		test('renders null variable as empty string with unset placeholder without mutating owner', () => {
			const owner = { 1: null };
			const { item, input } = createMountedItem(owner, 1, 'Var 1', {
				type: 'variable',
				nullable: true
			});

			expect(owner[1]).toBeNull();
			expect(item.was_unset).toBe(true);
			expect(item.was_in_bounds).toBe(true);
			expect(input.value).toBe('');
			expect(input.placeholder).toBe('unset');
			expect(input.dataset.unset).toBe('true');
			expect(input.value).not.toBe('NaN');
			expect(input.value).not.toBe('nil');
			expect(item.matches_filter('nan')).toBe(false);
			expect(item.matches_filter('nil')).toBe(false);
			expect(item.matches_filter('')).toBe(true);
		});

		test('renders null switch as empty string with "unset (nil)" placeholder without mutating owner', () => {
			const owner = [false, null];
			const { item, input } = createMountedItem(owner, 1, 'Switch 1', {
				type: 'boolean',
				nullable: true
			});

			expect(owner[1]).toBeNull();
			expect(item.was_unset).toBe(true);
			expect(item.was_in_bounds).toBe(true);
			expect(input.value).toBe('');
			expect(input.placeholder).toBe('unset (nil)');
			expect(input.dataset.unset).toBe('true');
			expect(input.value).not.toBe('nil');
		});

		test('renders undefined and missing object fields without mutating owner', () => {
			const ownerWithUndefined = { a: undefined };
			const { item: itemUndef, input: inputUndef } = createMountedItem(
				ownerWithUndefined,
				'a',
				'Undef Field'
			);

			expect(ownerWithUndefined.a).toBeUndefined();
			expect(itemUndef.was_unset).toBe(true);
			expect(itemUndef.was_in_bounds).toBe(true);
			expect(inputUndef.value).toBe('');
			expect(inputUndef.placeholder).toBe('unset');

			const ownerMissing = {};
			const { item: itemMissing, input: inputMissing } = createMountedItem(
				ownerMissing,
				'missing',
				'Missing Field',
				{ type: 'variable', nullable: true }
			);

			expect(Object.prototype.hasOwnProperty.call(ownerMissing, 'missing')).toBe(false);
			expect(itemMissing.was_unset).toBe(true);
			expect(itemMissing.was_in_bounds).toBe(false);
			expect(inputMissing.value).toBe('');
			expect(inputMissing.placeholder).toBe('unset');
		});

		test('renders out-of-bounds array index without expanding or mutating array', () => {
			const arr = [10, 20];
			const { item, input } = createMountedItem(arr, 5, 'Var 5', {
				type: 'variable',
				nullable: true
			});

			expect(arr.length).toBe(2);
			expect(Object.prototype.hasOwnProperty.call(arr, 5)).toBe(false);
			expect(item.was_unset).toBe(true);
			expect(item.was_in_bounds).toBe(false);
			expect(input.value).toBe('');
			expect(input.placeholder).toBe('unset');
			expect(input.dataset.unset).toBe('true');
		});
	});

	describe('explicit value representation', () => {
		test.each([
			{ val: 0, options: { type: 'variable', nullable: true }, expectedDisplay: '0' },
			{ val: 0, options: {}, expectedDisplay: '0' },
			{ val: false, options: { type: 'boolean', nullable: true }, expectedDisplay: 'false' },
			{ val: true, options: { type: 'boolean', nullable: true }, expectedDisplay: 'true' },
			{ val: 42, options: {}, expectedDisplay: '42' },
			{ val: -3.5, options: {}, expectedDisplay: '-3.5' },
			{ val: 'hero', options: {}, expectedDisplay: 'hero' },
			{ val: '', options: {}, expectedDisplay: '' },
			{ val: [1, 2, 3], options: {}, expectedDisplay: '1,2,3' }
		])('retains exact value and display for $val', ({ val, options, expectedDisplay }) => {
			const owner = { field: val };
			const { item, input } = createMountedItem(owner, 'field', 'Label', options);

			expect(item.was_unset).toBe(false);
			expect(input.value).toBe(expectedDisplay);
			expect(input.dataset.unset).toBeUndefined();
			expect(owner.field).toEqual(val);
		});
	});

	describe('untouched update_value() is a no-op', () => {
		test('preserves null, undefined, 0, false, and out-of-bounds indices without mutation', () => {
			const obj = {
				nullVal: null,
				undefVal: undefined,
				zeroVal: 0,
				falseVal: false
			};
			const arr = [0, false];

			const items = [
				createMountedItem(obj, 'nullVal', 'Null', { type: 'variable', nullable: true }),
				createMountedItem(obj, 'undefVal', 'Undef', { type: 'variable', nullable: true }),
				createMountedItem(obj, 'zeroVal', 'Zero', { type: 'variable', nullable: true }),
				createMountedItem(obj, 'falseVal', 'False', { type: 'boolean', nullable: true }),
				createMountedItem(obj, 'absentKey', 'Absent', { type: 'variable', nullable: true }),
				createMountedItem(arr, 4, 'OOB Var', { type: 'variable', nullable: true })
			];

			items.forEach(({ item }) => item.update_value());

			expect(obj.nullVal).toBeNull();
			expect(obj.undefVal).toBeUndefined();
			expect(obj.zeroVal).toBe(0);
			expect(obj.falseVal).toBe(false);
			expect(Object.prototype.hasOwnProperty.call(obj, 'absentKey')).toBe(false);
			expect(arr).toEqual([0, false]);
			expect(arr.length).toBe(2);
		});
	});

	describe('explicit edits and validation', () => {
		test('edits unset variable to number 42, number 0, and string "hello"', () => {
			const vars = [null, null, null];
			const v1 = createMountedItem(vars, 0, 'V0', { type: 'variable', nullable: true });
			const v2 = createMountedItem(vars, 1, 'V1', { type: 'variable', nullable: true });
			const v3 = createMountedItem(vars, 2, 'V2', { type: 'variable', nullable: true });

			setInput(v1.input, '42');
			setInput(v2.input, '0');
			setInput(v3.input, 'hello');

			v1.item.update_value();
			v2.item.update_value();
			v3.item.update_value();

			expect(vars[0]).toBe(42);
			expect(typeof vars[0]).toBe('number');
			expect(vars[1]).toBe(0);
			expect(typeof vars[1]).toBe('number');
			expect(vars[2]).toBe('hello');
			expect(typeof vars[2]).toBe('string');
		});

		test('edits 0-initialized variable to string "hello" or number 99', () => {
			const vars = [0, 0];
			const v0 = createMountedItem(vars, 0, 'V0', { type: 'variable', nullable: true });
			const v1 = createMountedItem(vars, 1, 'V1', { type: 'variable', nullable: true });

			setInput(v0.input, 'hello');
			setInput(v1.input, '99');

			v0.item.update_value();
			v1.item.update_value();

			expect(vars[0]).toBe('hello');
			expect(vars[1]).toBe(99);
		});

		test('edits unset switch to true and false', () => {
			const switches = [null, null];
			const s0 = createMountedItem(switches, 0, 'S0', { type: 'boolean', nullable: true });
			const s1 = createMountedItem(switches, 1, 'S1', { type: 'boolean', nullable: true });

			setInput(s0.input, 'true');
			setInput(s1.input, 'false');

			s0.item.update_value();
			s1.item.update_value();

			expect(switches[0]).toBe(true);
			expect(switches[1]).toBe(false);
		});

		test('edits explicit 0 number to 99 and explicit false boolean to true', () => {
			const obj = { gold: 0, flag: false };
			const numItem = createMountedItem(obj, 'gold', 'Gold');
			const boolItem = createMountedItem(obj, 'flag', 'Flag');

			setInput(numItem.input, '99');
			setInput(boolItem.input, 'true');

			numItem.item.update_value();
			boolItem.item.update_value();

			expect(obj.gold).toBe(99);
			expect(obj.flag).toBe(true);
		});

		test('edits explicit nullable value to null via "nil" or empty string', () => {
			const obj = { v1: 42, v2: 'abc', s1: true, s2: false };
			const i1 = createMountedItem(obj, 'v1', 'V1', { type: 'variable', nullable: true });
			const i2 = createMountedItem(obj, 'v2', 'V2', { type: 'variable', nullable: true });
			const i3 = createMountedItem(obj, 's1', 'S1', { type: 'boolean', nullable: true });
			const i4 = createMountedItem(obj, 's2', 'S2', { type: 'boolean', nullable: true });

			setInput(i1.input, 'nil');
			setInput(i2.input, '');
			setInput(i3.input, 'nil');
			setInput(i4.input, '');

			i1.item.update_value();
			i2.item.update_value();
			i3.item.update_value();
			i4.item.update_value();

			expect(obj.v1).toBeNull();
			expect(obj.v2).toBeNull();
			expect(obj.s1).toBeNull();
			expect(obj.s2).toBeNull();
		});

		test('trims trailing sparse holes when out-of-bounds slot is dirtied then cleared back to empty', () => {
			const arr = [10, 20];
			const oob = createMountedItem(arr, 5, 'Var 5', {
				type: 'variable',
				nullable: true
			});

			// Dirty and save into out-of-bounds slot
			setInput(oob.input, '77');
			oob.item.update_value();
			expect(arr.length).toBe(6);
			expect(arr[5]).toBe(77);

			// Clear back to empty and save again: trailing holes must be trimmed
			setInput(oob.input, '');
			oob.item.update_value();
			expect(arr.length).toBe(2);
			expect(arr).toEqual([10, 20]);
		});

		test('leaves original value intact on invalid number or invalid boolean input', () => {
			const obj = { num: 15, emptyNum: 25, flag: false };
			const n1 = createMountedItem(obj, 'num', 'Num', { type: 'number', nullable: false });
			const n2 = createMountedItem(obj, 'emptyNum', 'EmptyNum', {
				type: 'number',
				nullable: false
			});
			const b1 = createMountedItem(obj, 'flag', 'Flag', { type: 'boolean', nullable: true });

			setInput(n1.input, 'abc');
			setInput(n2.input, '');
			setInput(b1.input, 'maybe');

			n1.item.update_value();
			n2.item.update_value();
			b1.item.update_value();

			expect(obj.num).toBe(15);
			expect(obj.emptyNum).toBe(25);
			expect(obj.flag).toBe(false);
			expect(warnSpy).toHaveBeenCalledTimes(3);
		});

		test('reset_value() restores initial display and clears dirty flag', () => {
			const obj = { unsetVar: null, zeroVar: 0, falseSwitch: false };
			const u = createMountedItem(obj, 'unsetVar', 'Unset', {
				type: 'variable',
				nullable: true
			});
			const z = createMountedItem(obj, 'zeroVar', 'Zero', {
				type: 'variable',
				nullable: true
			});
			const f = createMountedItem(obj, 'falseSwitch', 'Flag', {
				type: 'boolean',
				nullable: true
			});

			setInput(u.input, '123');
			setInput(z.input, '456');
			setInput(f.input, 'true');

			expect(u.item.dirty).toBe(true);
			expect(z.item.dirty).toBe(true);
			expect(f.item.dirty).toBe(true);

			u.item.reset_value();
			z.item.reset_value();
			f.item.reset_value();

			expect(u.input.value).toBe('');
			expect(z.input.value).toBe('0');
			expect(f.input.value).toBe('false');
			expect(u.item.dirty).toBe(false);
			expect(z.item.dirty).toBe(false);
			expect(f.item.dirty).toBe(false);

			u.item.update_value();
			z.item.update_value();
			f.item.update_value();

			expect(obj.unsetVar).toBeNull();
			expect(obj.zeroVar).toBe(0);
			expect(obj.falseSwitch).toBe(false);
		});
	});
});
