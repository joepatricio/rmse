// Runs in sandbox

// Global state for manually selected game directory and active RGSS session
let manual_game_dir = '';
let backup_ui_generation = 0;
let active_ruby_client = null;
let current_rgss_session_id = null;

const RGSS_EXTENSION_RE = /\.(rxdata|rvdata|rvdata2)$/i;

function is_rgss_path(file_path) {
	return typeof file_path === 'string' && RGSS_EXTENSION_RE.test(file_path);
}

function path_ext(file_path) {
	if (typeof file_path !== 'string') {
		return '';
	}
	const normalized = file_path.replace(/\\/g, '/');
	const base = normalized.split('/').pop() || '';
	const dotIdx = base.lastIndexOf('.');
	if (dotIdx <= 0) {
		return '';
	}
	return base.slice(dotIdx).toLowerCase();
}

function set_ruby_client(client) {
	active_ruby_client = client || null;
}

function get_ruby_client(options = {}) {
	if (options && options.rubyClient) {
		return options.rubyClient;
	}
	if (active_ruby_client) {
		return active_ruby_client;
	}
	if (
		typeof window !== 'undefined' &&
		window.RubyWorkerClient &&
		typeof window.RubyWorkerClient.createRubyWorkerClient === 'function'
	) {
		active_ruby_client = window.RubyWorkerClient.createRubyWorkerClient();
		return active_ruby_client;
	}
	if (typeof require === 'function') {
		try {
			const mod = require('./ruby_worker_client');
			if (mod && typeof mod.createRubyWorkerClient === 'function') {
				active_ruby_client = mod.createRubyWorkerClient();
				return active_ruby_client;
			}
		} catch (err) {
			// Ignore if ruby_worker_client is unavailable without injection
		}
	}
	throw new Error('RubyWorkerClient is not available');
}

async function dispose_active_rgss_session(options = {}) {
	if (current_rgss_session_id === null || current_rgss_session_id === undefined) {
		return;
	}
	const prevId = current_rgss_session_id;
	current_rgss_session_id = null;
	try {
		const client = get_ruby_client(options);
		if (client && typeof client.disposeSession === 'function') {
			await client.disposeSession(prevId);
		}
	} catch (err) {
		console.warn('Failed to dispose previous RGSS session:', err);
	}
}

// Set the text of the given element
function set_text(selector, text) {
	const element = document.getElementById(selector);
	if (element) element.innerText = text;
	else console.log('Bad did happen');
}

/**
 * One item within a section.
 * This type of item is for objects associated with a single value.
 *
 * The item owns the ability to update its value by reading from the DOM and
 * then writing to the JSON object representing the savefile.
 */
class value_item {
	constructor(owner, field, label, options = {}) {
		const rawVal = owner[field];
		this.curr_val = rawVal;
		this.jobj = owner;
		this.field = field;
		this.labeltext = label;
		this.was_unset = rawVal === null || rawVal === undefined;
		this.was_in_bounds = Array.isArray(owner)
			? Number(field) < owner.length && Object.prototype.hasOwnProperty.call(owner, field)
			: Object.prototype.hasOwnProperty.call(owner, field);

		if (this.was_unset) {
			this.type = options.type || 'unset';
			this.nullable = options.nullable ?? true;
		} else if (Array.isArray(rawVal)) {
			this.type = 'array';
			this.nullable = options.nullable ?? false;
		} else if (options.type === 'variable') {
			this.type = 'variable';
			this.nullable = options.nullable ?? false;
		} else {
			this.type = options.type || typeof rawVal;
			this.nullable = options.nullable ?? false;
		}

		this.initial_display = this.was_unset ? '' : String(rawVal);
		this.dirty = false;
	}

	create_DOM() {
		let parent = document.createElement('div');
		parent.classList.add('item');
		let label = document.createElement('p');
		label.classList.add('label');
		label.textContent = this.labeltext;
		let input = document.createElement('input');
		input.setAttribute('type', 'text');
		input.classList.add('value');

		if (this.was_unset) {
			input.value = '';
			input.placeholder = this.type === 'boolean' ? 'unset (nil)' : 'unset';
			input.dataset.unset = 'true';
		} else {
			input.value = String(this.curr_val);
		}

		this.initial_display = input.value;
		this.dirty = false;

		input.addEventListener('input', () => {
			this.dirty = this.input_elem.value !== this.initial_display;
		});

		// Save the element for later
		this.input_elem = input;

		parent.appendChild(label);
		parent.appendChild(input);

		this.dom_elem = parent;
		return parent;
	}

	matches_filter(query) {
		if (!query) {
			return true;
		}
		const displayVal = this.input_elem
			? this.input_elem.value
			: this.was_unset
				? ''
				: String(this.curr_val);
		const haystack = [this.labeltext, String(this.field), displayVal].join(' ').toLowerCase();
		return haystack.includes(query);
	}

	update_value() {
		if (!this.input_elem) {
			return;
		}
		const rawInput = this.input_elem.value;
		if (!this.dirty && rawInput === this.initial_display) {
			return;
		}

		const trimmed = rawInput.trim();
		const lower = trimmed.toLowerCase();

		if (
			this.nullable &&
			(lower === 'null' ||
				lower === 'nil' ||
				lower === 'undefined' ||
				(trimmed === '' && this.type !== 'string'))
		) {
			if (!this.was_in_bounds && Array.isArray(this.jobj)) {
				delete this.jobj[this.field];
				while (
					this.jobj.length > 0 &&
					!Object.prototype.hasOwnProperty.call(this.jobj, this.jobj.length - 1)
				) {
					this.jobj.pop();
				}
			} else {
				this.jobj[this.field] = null;
			}
			return;
		}

		if (this.type === 'number') {
			if (trimmed === '') {
				console.warn(
					`Invalid number input for ${this.labeltext}: "${this.input_elem.value}"`
				);
				return;
			}
			const newval = Number(trimmed);
			if (!Number.isFinite(newval)) {
				console.warn(
					`Invalid number input for ${this.labeltext}: "${this.input_elem.value}"`
				);
				return;
			}
			this.jobj[this.field] = newval;
		} else if (this.type === 'variable') {
			if (trimmed !== '') {
				const num = Number(trimmed);
				if (!Number.isNaN(num) && Number.isFinite(num)) {
					this.jobj[this.field] = num;
				} else if (lower === 'true') {
					this.jobj[this.field] = true;
				} else if (lower === 'false') {
					this.jobj[this.field] = false;
				} else {
					this.jobj[this.field] = rawInput;
				}
			} else {
				this.jobj[this.field] = rawInput;
			}
		} else if (this.type === 'boolean') {
			if (lower === 'true' || lower === '1') {
				this.jobj[this.field] = true;
			} else if (lower === 'false' || lower === '0') {
				this.jobj[this.field] = false;
			} else {
				console.warn(
					`Invalid boolean input for ${this.labeltext}: "${this.input_elem.value}"`
				);
				return;
			}
		} else if (this.type === 'array') {
			this.jobj[this.field] = rawInput.split(',').map((s) => s.trim());
		} else if (this.type === 'unset') {
			if (trimmed !== '') {
				const num = Number(trimmed);
				if (!Number.isNaN(num) && Number.isFinite(num)) {
					this.jobj[this.field] = num;
				} else if (lower === 'true') {
					this.jobj[this.field] = true;
				} else if (lower === 'false') {
					this.jobj[this.field] = false;
				} else {
					this.jobj[this.field] = rawInput;
				}
			} else {
				this.jobj[this.field] = null;
			}
		} else {
			this.jobj[this.field] = rawInput;
		}
	}

	reset_value() {
		if (this.input_elem) {
			this.input_elem.value = this.initial_display;
		}
		this.dirty = false;
	}
}

/**
 * One item within a character section.
 * This type of item is for characters and their stats.
 *
 * The item owns the ability to update its value by reading from the DOM and
 * then writing to the JSON object representing the savefile.
 */
class character_item {
	constructor(actor, context, actors_data, classes_data) {
		this.actor = actor || {};
		this.ctx = context;
		this.actors_data = actors_data;
		this.classes_data = classes_data;
		// Extract the actual array from _paramPlus (which may be wrapped in RM format)
		this.paramPlus = get_rm_arr(this.actor, '_paramPlus') || [];
	}

	create_DOM() {
		let parent = document.createElement('div');
		parent.classList.add('section-content');
		parent.classList.add('character-content');
		let header = document.createElement('h3');
		header.classList.add('character-name');
		header.textContent = this.actor._name || '';
		parent.appendChild(header);

		// Experience field (appears first, before HP/MP/TP)
		if (this.ctx.exp) {
			let exp_div = document.createElement('div');
			exp_div.classList.add('item');
			exp_div.classList.add('character-item');

			let exp_label = document.createElement('p');
			exp_label.classList.add('label');
			exp_label.textContent = this.ctx.exp.name;
			exp_div.appendChild(exp_label);

			let exp_input = document.createElement('input');
			exp_input.setAttribute('type', 'text');
			exp_input.classList.add('value');
			// Get XP for the actor's current class (or numeric _exp for RGSS XP/VX)
			let expVal = 0;
			if (typeof this.actor._exp === 'number') {
				expVal = this.actor._exp;
			} else if (this.actor._exp && typeof this.actor._exp === 'object') {
				expVal = this.actor._exp[this.actor._classId] ?? 0;
			}
			exp_input.value = expVal;
			exp_div.appendChild(exp_input);

			parent.appendChild(exp_div);

			this.ctx.exp['elem'] = exp_input;

			// Display next level XP as a separate read-only line
			if (this.actors_data && this.classes_data && this.actor._actorId) {
				const actor_data = this.actors_data[this.actor._actorId];
				if (actor_data && actor_data.classId) {
					const class_data = this.classes_data[actor_data.classId];
					if (class_data && class_data.expParams) {
						const next_level_xp = exp_for_level(
							this.actor._level + 1,
							class_data.expParams
						);

						let next_level_div = document.createElement('div');
						next_level_div.classList.add('item');
						next_level_div.classList.add('character-item');

						let next_level_label = document.createElement('p');
						next_level_label.classList.add('label');
						next_level_label.textContent = 'Next level';
						next_level_div.appendChild(next_level_label);

						let next_level_value = document.createElement('p');
						next_level_value.classList.add('value');
						next_level_value.textContent = next_level_xp;
						next_level_value.style.lineHeight = '2em';
						next_level_div.appendChild(next_level_value);

						parent.appendChild(next_level_div);
					}
				}
			}
		}

		// These three values are the current levels (HP, MP, TP)
		Object.entries(this.ctx.current).forEach((entry) => {
			let [idx, value] = entry;
			let subvalue = document.createElement('div');
			subvalue.classList.add('item');
			subvalue.classList.add('character-item');

			let sublabel = document.createElement('p');
			sublabel.classList.add('label');
			sublabel.textContent = value.name;
			subvalue.appendChild(sublabel);

			let subinput = document.createElement('input');
			subinput.setAttribute('type', 'text');
			subinput.classList.add('value');
			subinput.value = this.actor[idx] ?? 0;
			subvalue.appendChild(subinput);

			parent.appendChild(subvalue);

			value['elem'] = subinput;
		});

		// And of course these have to be just subtly different from the above
		this.ctx.static.forEach((value, idx) => {
			let subvalue = document.createElement('div');
			subvalue.classList.add('item');
			subvalue.classList.add('character-item');

			let sublabel = document.createElement('p');
			sublabel.classList.add('label');
			sublabel.textContent = value.name;
			subvalue.appendChild(sublabel);

			let subinput = document.createElement('input');
			subinput.setAttribute('type', 'text');
			subinput.classList.add('value');
			subinput.value = this.paramPlus[idx] ?? 0;
			subvalue.appendChild(subinput);

			parent.appendChild(subvalue);

			value['elem'] = subinput;
		});

		return parent;
	}

	update_value() {
		// Update experience
		if (this.ctx.exp && this.ctx.exp['elem']) {
			const expNum = Number(this.ctx.exp['elem'].value);
			if (Number.isFinite(expNum)) {
				if (typeof this.actor._exp === 'number') {
					this.actor._exp = expNum;
				} else if (this.actor._exp && typeof this.actor._exp === 'object') {
					this.actor._exp[this.actor._classId] = expNum;
				}
			}
		}

		// Update current stats (HP, MP, TP)
		Object.entries(this.ctx.current).forEach((entry) => {
			let [idx, value] = entry;
			if (!value['elem']) {
				return;
			}
			const num = Number(value['elem'].value);
			if (!Object.prototype.hasOwnProperty.call(this.actor, idx) && num === 0) {
				return;
			}
			if (Number.isFinite(num)) {
				this.actor[idx] = num;
			}
		});

		// Update static params (Max HP, Attack, etc.)
		this.ctx.static.forEach((value, idx) => {
			if (!value['elem']) {
				return;
			}
			const num = Number(value['elem'].value);
			if (idx >= this.paramPlus.length && num === 0) {
				return;
			}
			if (Number.isFinite(num)) {
				this.paramPlus[idx] = num;
			}
		});
	}

	reset_value() {
		// Reset experience
		if (this.ctx.exp && this.ctx.exp['elem']) {
			let expVal = 0;
			if (typeof this.actor._exp === 'number') {
				expVal = this.actor._exp;
			} else if (this.actor._exp && typeof this.actor._exp === 'object') {
				expVal = this.actor._exp[this.actor._classId] ?? 0;
			}
			this.ctx.exp['elem'].value = expVal;
		}

		// Reset current stats (HP, MP, TP)
		Object.entries(this.ctx.current).forEach((entry) => {
			let [idx, value] = entry;
			if (value['elem']) {
				value['elem'].value = this.actor[idx] ?? 0;
			}
		});

		// Reset static params (Max HP, Attack, etc.)
		this.ctx.static.forEach((value, idx) => {
			if (value['elem']) {
				value['elem'].value = this.paramPlus[idx] ?? 0;
			}
		});
	}
}

/**
 * One section of the savefile.
 * Sections are delimited by headers and group logical collections of items.
 *
 * Sections do not create their own values (because that is owned by the
 * higher-level parsing code that understands savefiles), but they own the
 * created values.
 */
class section {
	constructor(name) {
		this.name = name;
		this.items = [];
		this.filterable = false;
	}

	add_item(item) {
		this.items.push(item);
	}

	add_extras(extras_arr) {
		this.extras = extras_arr;
	}

	create_DOM() {
		let section_div = document.createElement('div');
		section_div.classList.add('section');
		let header = document.createElement('h2');
		header.classList.add('section-header');
		header.classList.add('expanded');
		header.textContent = this.name;
		let filter_div = null;
		let section_content = document.createElement('div');
		section_content.classList.add('section-content');
		let extras_div = document.createElement('div');

		if (this.filterable) {
			filter_div = document.createElement('div');
			filter_div.classList.add('section-filter');

			let filter_input = document.createElement('input');
			filter_input.setAttribute('type', 'search');
			filter_input.classList.add('section-filter-input');
			filter_input.placeholder = 'Filter ' + this.name.toLowerCase() + '…';
			filter_div.appendChild(filter_input);

			let filter_status = document.createElement('span');
			filter_status.classList.add('section-filter-status');
			filter_status.classList.add('section-hidden');
			filter_div.appendChild(filter_status);

			this.filter_input = filter_input;
			this.filter_status = filter_status;

			filter_input.addEventListener('input', () => {
				this.apply_filter();
			});
		}

		const collapsible = filter_div
			? [filter_div, section_content, extras_div]
			: [section_content, extras_div];

		// Enable expand / collapse behavior
		header.onclick = (event) => {
			if (event.target.classList.contains('expanded')) {
				event.target.classList.remove('expanded');
				event.target.classList.add('collapsed');
				collapsible.forEach((el) => el.classList.add('section-hidden'));
			} else {
				event.target.classList.add('expanded');
				event.target.classList.remove('collapsed');
				collapsible.forEach((el) => el.classList.remove('section-hidden'));
			}
		};

		section_div.appendChild(header);
		if (filter_div) {
			section_div.appendChild(filter_div);
		}
		section_div.appendChild(section_content);
		this.items.forEach((item) => {
			section_content.appendChild(item.create_DOM());
		});

		// Add dropdown for extra items, if desired
		if (this.extras) {
			extras_div.classList.add('extras');
			// Add a label
			let extras_label = document.createElement('p');
			extras_label.classList.add('extras');
			extras_label.textContent = 'Add to inventory: ';
			extras_div.appendChild(extras_label);

			// Create the dropdown list
			let select_list = document.createElement('select');
			select_list.classList.add('extras');

			// Create and append the options
			this.extras.forEach((extra) => {
				let option = document.createElement('option');
				option.context = extra;
				option.text = extra.name;
				select_list.appendChild(option);
			});
			extras_div.appendChild(select_list);

			// Create the button
			let btnadd = document.createElement('button');
			btnadd.onclick = (event) => {
				let val = select_list.options[select_list.selectedIndex].context;
				// Add the item to the JSON object
				val.obj[val.id] = 1;

				// Create the new item
				let item = new value_item(val.obj, val.id, val.name);
				this.add_item(item);

				// Add to the DOM
				section_content.appendChild(item.create_DOM());
			};
			btnadd.textContent = 'Add item';
			extras_div.appendChild(btnadd);

			section_div.appendChild(extras_div);
		}

		return section_div;
	}

	update_values() {
		this.items.forEach((item) => {
			item.update_value();
		});
	}

	reset_values() {
		this.items.forEach((item) => {
			item.reset_value();
		});
	}

	apply_filter() {
		if (!this.filter_input) {
			return;
		}
		const query = this.filter_input.value.trim().toLowerCase();
		let visible = 0;
		this.items.forEach((item) => {
			const matches = item.matches_filter(query);
			if (matches) {
				visible++;
			}
			if (item.dom_elem) {
				item.dom_elem.classList.toggle('item-hidden', !matches);
			}
		});
		if (this.filter_status) {
			if (query) {
				this.filter_status.textContent = `Showing ${visible} of ${this.items.length}`;
				this.filter_status.classList.remove('section-hidden');
			} else {
				this.filter_status.textContent = '';
				this.filter_status.classList.add('section-hidden');
			}
		}
	}
}

function build_item_table(json) {
	let item_table = [];
	json.forEach((item, index) => {
		if (item.name.length !== 0) {
			item_table[index] = {
				name: item.name,
				description: item.description
			};
		}
	});
	return item_table;
}

/**
 * Calculate experience points required for a given level using RPGMaker formula
 * @param {number} level - The level to calculate XP for
 * @param {Array} expParams - [basis, extra, acc_a, acc_b] from Classes.json
 * @returns {number} Experience points required for that level
 */
function exp_for_level(level, expParams) {
	const basis = expParams[0];
	const extra = expParams[1];
	const acc_a = expParams[2];
	const acc_b = expParams[3];
	return Math.round(
		(basis * Math.pow(level - 1, 0.9 + acc_a / 250) * level * (level + 1)) /
			(6 + Math.pow(level, 2) / 50 / acc_b) +
			(level - 1) * extra
	);
}

function build_attribute_context() {
	let ctx = {
		static: [],
		current: {},
		exp: {}
	};

	ctx.exp = {
		name: 'Current XP'
	};
	ctx.current['_hp'] = {
		name: 'Current HP'
	};
	ctx.current['_mp'] = {
		name: 'Current MP'
	};
	ctx.current['_tp'] = {
		name: 'Current TP'
	};
	ctx.static[0] = {
		name: 'Max HP'
	};
	ctx.static[1] = {
		name: 'Max MP'
	};
	ctx.static[2] = {
		name: 'Attack'
	};
	ctx.static[3] = {
		name: 'Defense'
	};
	ctx.static[4] = {
		name: 'Magic Attack'
	};
	ctx.static[5] = {
		name: 'Magic Defense'
	};
	ctx.static[6] = {
		name: 'Agility'
	};
	ctx.static[7] = {
		name: 'Luck'
	};

	return ctx;
}

/**
 * Loads one set of value_items from the json.
 *
 * RPGM tends to store related values in maps. This is for things like inventory
 * sections. This is a helper function to read these name, value pairs and load
 * them as sections in the section array.
 */
function load_section(name, json_parent, section_arr, ctx, extras) {
	if (!json_parent || typeof json_parent !== 'object') {
		return;
	}
	let section_obj = new section(name);

	if (Object.entries(json_parent).length > 0) {
		Object.entries(json_parent).forEach((entry) => {
			const [id, quantity] = entry;

			if (id === '@c' || id === '@') {
				// This is extra metadata, don't display it
				return;
			}

			// Perform context lookup, if available
			let name = String(id);
			if (ctx[id]) {
				name = ctx[id].name;
			}

			// Create the item in the section
			section_obj.add_item(new value_item(json_parent, id, name));
		});
		if (extras) {
			section_obj.add_extras(extras);
		}
		section_arr.push(section_obj);
	}
}

/**
 * RPGM treats some things (like the internal variables) differently
 * from others (like inventory items). This is annoying, but whattaya
 * gonna do?
 *
 * This function is almost the same as the above, with two differences:
 *   1. It iterates over an array instead of object entries
 *   2. It ignores entries whose value is null
 */
function load_array_section(name, json_parent, section_arr, ctx, is_switch = false) {
	if (!Array.isArray(json_parent)) {
		return;
	}
	let section_obj = new section(name);
	if (name === 'Variables' || name === 'Switches') {
		section_obj.filterable = true;
	}

	const hasCtx = Array.isArray(ctx) && ctx.length > 0;
	const total = hasCtx ? Math.max(json_parent.length, ctx.length) : json_parent.length;

	if (total > 0) {
		const itemOptions =
			is_switch || name === 'Switches'
				? { type: 'boolean', nullable: true }
				: { type: 'variable', nullable: true };
		for (let idx = 0; idx < total; idx++) {
			const label =
				hasCtx && ctx[idx] != null && String(ctx[idx]).length > 0
					? String(ctx[idx])
					: String(idx);
			section_obj.add_item(new value_item(json_parent, idx, label, itemOptions));
		}
		section_arr.push(section_obj);
	}
}

/**
 * The party object only contains items which are currently in the inventory. As
 * the user might reasonably want to add new items not currently owned, this
 * function will produce a list of those new items.
 *
 * item_ctx is an array of items, while item_obj associates item IDs with
 * quantities.
 */
function load_extra_items(item_obj, item_ctx) {
	let extra_items = [];
	item_ctx.forEach((item) => {
		if (
			item &&
			item['name'] &&
			item['name'].length > 0 &&
			item['name'][0] !== '-' &&
			!item_obj[item.id]
		) {
			extra_items.push({
				name: item['name'],
				id: item['id'],
				obj: item_obj
			});
		}
	});
	return extra_items;
}

/**
 * RPGMaker uses a custom JSON stringifier that adds some additional metadata to the
 * serialized JSON object. For example, arrays are not stored directly in their parent
 * objects, but instead are stored with a key of "@a" and a value of the array.
 */
function get_rm_arr(obj, field) {
	if (!obj || typeof obj !== 'object') {
		return null;
	}
	let arr = obj[field];

	if (arr == null) {
		return null;
	}

	if (Array.isArray(arr)) {
		return arr;
	}

	if (typeof arr === 'object' && Array.isArray(arr['@a'])) {
		return arr['@a'];
	}

	return null;
}

function inventory_section(name, json_obj, context, sections) {
	let ctx_obj = {};
	let item_extras = null;
	if (context) {
		ctx_obj = JSON.parse(context);
		item_extras = load_extra_items(json_obj, ctx_obj);
	}
	load_section(name, json_obj, sections, ctx_obj, item_extras);
}

/**
 * Build the sections for the editor.
 * This function handles the semantic section building, while the section and
 * item classes handle building the actual UI.
 */
function build_sections(json, context = {}) {
	context = context || {};
	let sections = [];
	if (!json || typeof json !== 'object') {
		return sections;
	}

	if ('party' in json && json['party']) {
		// Common section
		let common = new section('Common');
		common.add_item(new value_item(json['party'], '_gold', 'Gold'));
		common.add_item(new value_item(json['party'], '_steps', 'Steps'));
		sections.push(common);

		// Character section

		// Note: attributes seem to be fixed in the RPGMaker code itself rather
		//       than defined in the game data. I don't know if the game can
		//       change the definition of these fields, but they are hard-coded
		//       at https://dev.azure.com/je-can-code/RPG%20Maker/_git/rmmz?path=/test-bed/js/rmmz_objects.js&version=GC865a2d06c3b3459496ec380577156ea8ddfb511e&line=2402&lineEnd=2403&lineStartColumn=1&lineEndColumn=1&lineStyle=plain&_a=contents
		let party = new section('Characters');
		// Build the character sections for every character in the party
		let party_actors = get_rm_arr(json['party'], '_actors') || [];
		// Parse Actors.json and Classes.json if available
		let actors_data = context['actors'] ? JSON.parse(context['actors']) : null;
		let classes_data = context['classes'] ? JSON.parse(context['classes']) : null;
		let actor_arr = json['actors'] ? get_rm_arr(json['actors'], '_data') : null;
		party_actors.forEach((actor_idx) => {
			let actor_obj =
				typeof actor_idx === 'object' && actor_idx !== null
					? actor_idx
					: actor_arr
						? actor_arr[actor_idx]
						: null;
			if (!actor_obj) {
				return;
			}
			let party_ctx = build_attribute_context(); // Performs the mapping described above
			party.add_item(new character_item(actor_obj, party_ctx, actors_data, classes_data));
		});
		sections.push(party);

		// Inventory
		if (json['party']['_items']) {
			inventory_section('Items', json['party']['_items'], context['items'], sections);
		}
		if (json['party']['_weapons']) {
			inventory_section('Weapons', json['party']['_weapons'], context['weapons'], sections);
		}
		if (json['party']['_armors']) {
			inventory_section('Armor', json['party']['_armors'], context['armors'], sections);
		}
	}

	let sys_json = null;
	const sys_raw = context['system'] || context['variables'];
	if (sys_raw) {
		try {
			sys_json = typeof sys_raw === 'string' ? JSON.parse(sys_raw) : sys_raw;
		} catch (err) {
			console.warn('Failed to parse System.json context:', err);
		}
	}

	// Switches section
	if ('switches' in json && json['switches']) {
		const sw_ctx = sys_json && Array.isArray(sys_json.switches) ? sys_json.switches : [];
		load_array_section(
			'Switches',
			get_rm_arr(json['switches'], '_data'),
			sections,
			sw_ctx,
			true
		);
	}

	// Variables section
	if ('variables' in json && json['variables']) {
		const var_ctx = sys_json && Array.isArray(sys_json.variables) ? sys_json.variables : [];
		load_array_section(
			'Variables',
			get_rm_arr(json['variables'], '_data'),
			sections,
			var_ctx,
			false
		);
	}

	return sections;
}

async function confirm_discard_edits(actionLabel) {
	return window.ipc_bridge.confirm_dialog({
		message: 'Unsaved changes in the editor will be lost.',
		detail: actionLabel + ' anyway?'
	});
}

async function app_confirm(message, detail = '') {
	return window.ipc_bridge.confirm_dialog({ message, detail });
}

function restore_window_focus() {
	if (
		typeof window !== 'undefined' &&
		window.ipc_bridge &&
		typeof window.ipc_bridge.focus_window === 'function'
	) {
		void window.ipc_bridge.focus_window();
	}
}

function reload_current_save(fdata, delayMs = 0) {
	const do_reload = () => {
		window.ipc_bridge.load_file(fdata['savefile'], manual_game_dir, handle_file_load);
	};
	if (delayMs > 0) {
		setTimeout(do_reload, delayMs);
	} else {
		do_reload();
	}
}

async function open_another_file() {
	if (!(await confirm_discard_edits('Open another file'))) {
		return;
	}
	window.ipc_bridge.open_file(manual_game_dir, handle_file_load);
}

/**
 * The "palette" is the floating div containing the buttons the user can use to
 * (for example) save changes and otherwise interact with the system.
 *
 * Takes a context object structured like so:
 * {
 *   'filename' => Base name of the file (for printing)
 *   'savefile' => Full path to the save file
 *   'rm_root'  => Root RPGMaker directory path
 *   'json_txt' => Original JSON text from the save file
 *   'object'   => Parsed JSON object
 */
function build_palette(sections, fdata) {
	let palette = document.getElementById('palette');
	if (!palette) {
		return;
	}

	let reloadbtn = document.createElement('button');
	reloadbtn.textContent = 'Reload from disk';
	reloadbtn.classList.add('palette-button');
	reloadbtn.disabled = !fdata['savefile'];
	reloadbtn.onclick = async () => {
		if (!(await confirm_discard_edits('Reload from disk'))) {
			return;
		}
		set_text('statustext', 'Reloading from disk...');
		reload_current_save(fdata);
	};

	let openbtn = document.createElement('button');
	openbtn.textContent = 'Open another file...';
	openbtn.classList.add('palette-button');
	openbtn.onclick = async () => {
		await open_another_file();
	};

	let savebtn = document.createElement('button');
	savebtn.textContent = 'Overwrite ' + fdata['filename'];
	savebtn.classList.add('palette-button');
	savebtn.onclick = (event) => {
		void handle_save(fdata['savefile'], fdata['object'], fdata['rm_root'], sections, fdata);
	};

	let saveasbtn = document.createElement('button');
	saveasbtn.textContent = 'Save as...';
	saveasbtn.classList.add('palette-button');
	saveasbtn.onclick = (event) => {
		void handle_save('', fdata['object'], fdata['rm_root'], sections, fdata);
	};

	let jdumpbtn = document.createElement('button');
	jdumpbtn.textContent = 'Dump raw JSON';
	jdumpbtn.classList.add('palette-button');
	jdumpbtn.onclick = (event) => {
		dump_json(fdata['json_txt'], fdata['rm_root']);
	};

	let resetbtn = document.createElement('button');
	resetbtn.textContent = 'Revert all changes';
	resetbtn.classList.add('palette-button');
	resetbtn.onclick = (event) => {
		sections.forEach((section) => {
			section.reset_values();
		});
	};

	palette.appendChild(reloadbtn);
	palette.appendChild(openbtn);
	palette.appendChild(savebtn);
	palette.appendChild(saveasbtn);
	palette.appendChild(jdumpbtn);
	palette.appendChild(resetbtn);

	// Add backup UI to the upper right area - will be populated asynchronously
	load_backup_ui(fdata);
}

async function load_backup_ui(fdata) {
	const backup_ui = document.getElementById('backup_ui');
	if (!backup_ui || typeof window === 'undefined' || !window.ipc_bridge?.get_backup_info) {
		return;
	}
	const generation = ++backup_ui_generation;

	// Clear any existing backup UI
	backup_ui.innerHTML = '';

	try {
		const backups = await window.ipc_bridge.get_backup_info(fdata['savefile']);

		if (generation !== backup_ui_generation) {
			return;
		}

		if (backups.length === 0) {
			return; // No backups, don't show UI
		}

		// Create a container for backup controls
		const backup_container = document.createElement('div');
		backup_container.classList.add('backup-controls');

		// Create dropdown for backup selection
		const backup_select = document.createElement('select');
		backup_select.classList.add('backup-select');

		// Add backups to dropdown
		backups.forEach((backup) => {
			const option = document.createElement('option');
			option.value = backup.path;
			const date = new Date(backup.created);
			option.textContent = `${date.toLocaleString()} (${format_size(backup.size)})`;
			backup_select.appendChild(option);
		});

		// Create restore button
		const restore_btn = document.createElement('button');
		restore_btn.textContent = 'Restore backup';
		restore_btn.classList.add('palette-button');
		restore_btn.onclick = async (event) => {
			const selected_backup = backup_select.value;
			if (!selected_backup) {
				set_text('statustext', 'No backup selected');
				return;
			}

			if (
				await app_confirm(
					'Restore from backup?',
					'This will reload the file from the selected backup.'
				)
			) {
				set_text('statustext', 'Restoring from backup...');
				const result = await window.ipc_bridge.restore_backup(
					selected_backup,
					fdata['savefile']
				);

				if (result.success) {
					set_text('statustext', 'Backup restored successfully. Reloading...');
					reload_current_save(fdata, 500);
				} else {
					set_text('statustext', 'Failed to restore backup: ' + result.error);
				}
			}
		};

		// Create clear backups button
		const clear_btn = document.createElement('button');
		clear_btn.textContent = 'Clear all backups';
		clear_btn.classList.add('palette-button');
		clear_btn.onclick = async (event) => {
			if (
				await app_confirm(
					`Delete all ${backups.length} backup(s)?`,
					'This cannot be undone.'
				)
			) {
				set_text('statustext', 'Clearing backups...');
				const result = await window.ipc_bridge.clear_backups(fdata['savefile']);

				if (result.success) {
					set_text('statustext', `Deleted ${result.count} backup(s)`);
					// Remove backup UI from palette
					backup_container.remove();
				} else {
					set_text('statustext', 'Failed to clear backups: ' + result.error);
				}
			}
		};

		backup_container.appendChild(backup_select);
		backup_container.appendChild(restore_btn);
		backup_container.appendChild(clear_btn);
		backup_ui.appendChild(backup_container);
	} catch (err) {
		if (generation === backup_ui_generation) {
			console.error('Error loading backup UI:', err);
		}
	}
}

function format_size(bytes) {
	if (bytes < 1024) return bytes + ' B';
	else if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
	else return (bytes / 1048576).toFixed(1) + ' MB';
}

function dump_json(obj, rm_root) {
	window.ipc_bridge.dump_json(obj, rm_root, (status) => {
		if (status.length > 0) {
			set_text('statustext', 'Dumped raw JSON to ' + status);
		} else {
			set_text('statustext', 'Could not dump raw JSON!');
		}
	});
}

async function handle_save(outfile, json, rm_root, sections, fdata, options = {}) {
	set_text('statustext', 'Saving ' + (outfile || 'file...'));
	// This will update the json object to contain the new values
	(sections || []).forEach((sec) => {
		sec.update_values();
	});

	const useRgss = outfile ? is_rgss_path(outfile) : Boolean(fdata && fdata.format === 'rgss');

	const resolveBasename = async (filePath) => {
		if (
			typeof window !== 'undefined' &&
			window.ipc_bridge &&
			typeof window.ipc_bridge.basename === 'function'
		) {
			return await window.ipc_bridge.basename(filePath);
		}
		return filePath.replace(/\\/g, '/').split('/').pop();
	};

	if (useRgss) {
		let encodedBytes;
		try {
			set_text('statustext', 'Encoding RGSS save via Ruby.wasm...');
			const client = get_ruby_client(options);
			encodedBytes = await client.encodeSave(json);
		} catch (err) {
			set_text('statustext', 'Error encoding RGSS save: ' + err.message);
			console.error('RGSS encode failed:', err);
			return '';
		}

		const defaultExt = path_ext((fdata && (fdata.savefile || fdata.filename)) || outfile);
		let status = '';
		try {
			status = await window.ipc_bridge.save_binary_file(outfile, encodedBytes, rm_root, {
				defaultExt
			});
		} catch (err) {
			set_text('statustext', 'Error saving ' + outfile);
			console.error('Error saving RGSS file:', err);
			return '';
		}

		if (status && status.length > 0) {
			set_text('statustext', 'Saved ' + status);
			const saved_fdata = {
				...(fdata || {}),
				savefile: status,
				filename: await resolveBasename(status)
			};
			load_backup_ui(saved_fdata);
		} else {
			set_text('statustext', 'Error saving ' + outfile);
		}
		return status || '';
	}

	// Now save the json
	return await new Promise((resolve) => {
		window.ipc_bridge.save_file(outfile, JSON.stringify(json), rm_root, async (status) => {
			if (status && status.length > 0) {
				set_text('statustext', 'Saved ' + status);
				// Refresh backup UI immediately after save
				// Update fdata with the saved file path (in case of "Save as...")
				const saved_fdata = {
					...(fdata || {}),
					savefile: status,
					filename: await resolveBasename(status)
				};
				load_backup_ui(saved_fdata);
			} else {
				set_text('statustext', 'Error saving ' + outfile);
			}
			resolve(status || '');
		});
	});
}

/**
 * Parse the JSON data, load each section, and create the DOM.
 *
 * Receives a context object structured like so:
 * {
 *   'savefile' => Full path to the save file
 *   'rm_root'  => Root RPGMaker directory path
 *   'json_txt' => The decoded but unparsed JSON from the save file
 *   <section contexts> => Things like item and variable definitions
 *
 * Produces a context object structured like so:
 * {
 *   'filename' => Base name of the file (for printing)
 *   'savefile' => Full path to the save file
 *   'rm_root'  => Root RPGMaker directory path
 *   'json_txt' => Original JSON text from the save file
 *   'object'   => Parsed JSON object
 */
function clear_editor_dom() {
	if (document.activeElement instanceof HTMLElement) {
		document.activeElement.blur();
	}
	const content_div = document.getElementById('content');
	const palette_div = document.getElementById('palette');
	if (content_div) {
		content_div.innerHTML = '';
	}
	if (palette_div) {
		palette_div.innerHTML = '';
	}
}

async function handle_file_load(filename, context_obj, options = {}) {
	set_text('statustext', 'Handling file load for ' + filename);

	if (!context_obj) {
		set_text('statustext', 'File load cancelled');
		restore_window_focus();
		return;
	}
	if (context_obj.error) {
		set_text('statustext', 'Error loading file: ' + context_obj.error);
		console.error('File load failed for ' + filename + ':', context_obj.error);
		restore_window_focus();
		return;
	}

	await dispose_active_rgss_session(options);

	const backup_ui = document.getElementById('backup_ui');
	if (backup_ui) {
		backup_ui.innerHTML = '';
	}

	let fdata = {};
	fdata['filename'] = filename;
	fdata['savefile'] = context_obj['savefile'];
	fdata['rm_root'] = context_obj['rm_root'];

	const isRgss =
		context_obj.format === 'rgss' || is_rgss_path(context_obj['savefile'] || filename);

	if (isRgss) {
		try {
			set_text('statustext', 'Decoding RGSS save via Ruby.wasm...');
			const client = get_ruby_client(options);
			const rawBytes =
				context_obj.raw_bytes instanceof Uint8Array
					? context_obj.raw_bytes
					: new Uint8Array(context_obj.raw_bytes || []);
			const decoded = await client.decodeSave(rawBytes);
			fdata['format'] = 'rgss';
			fdata['rgss_session_id'] = decoded.rgss_session_id;
			fdata['object'] = decoded;
			fdata['json_txt'] = JSON.stringify(decoded);
			if (decoded.rgss_session_id !== undefined && decoded.rgss_session_id !== null) {
				current_rgss_session_id = decoded.rgss_session_id;
			}
		} catch (err) {
			set_text('statustext', 'Error decoding RGSS save: ' + err.message);
			console.error('RGSS decode failed for ' + filename + ':', err);
			restore_window_focus();
			return;
		}
	} else {
		let json_txt = context_obj['json_txt'];
		fdata['format'] = context_obj['format'] || 'json';
		fdata['json_txt'] = json_txt; // Store original JSON for dumping
		fdata['object'] = JSON.parse(json_txt);
	}

	let sections = build_sections(fdata['object'], context_obj);

	// Clear previous content and palette to prevent memory leaks
	clear_editor_dom();
	++backup_ui_generation;

	const content_div = document.getElementById('content');
	if (content_div) {
		sections.forEach((sec) => {
			content_div.appendChild(sec.create_DOM());
		});
	}

	build_palette(sections, fdata);
	hide_dropzone();
	if (isRgss) {
		set_text('statustext', 'Loaded ' + filename);
	}
	restore_window_focus();
	return fdata;
}

/*
 * Code flows:
 * - File load
 *   drop_handler (renderer.js)          => Get the file path
 *    ipc_bridge.load_json (preload.js)  => Send file path to IPC
 *     load_rm_file (main.js)            => Call into rm_load library
 *      rm_loader.load (rm_load.js)      => Read and decode file, return ctx obj
 *    handle_file_load (renderer.js)     => Build the sections, create DOM
 *
 * - File save
 *   onclick (build_palette) (renderer.js)
 *    handle_save (renderer.js)          => Update JSON
 *     ipc_bridge.save_file (preload.js) => Send JSON to IPC
 *      save_file (main.js)              => Call into rm_load library
 *       rm_loader.save (rm_load.js)     => Encode and write the file
 *     callback (handle_save) (renderer.js) => Write status
 *
 * "Use electron" they said. "It will make things easy" they said...
 */

function hide_dropzone() {
	const dz = document.getElementById('receive_file');
	if (dz) {
		dz.classList.add('dropzone-hidden');
	}
	const manual_controls = document.getElementById('manual_dir_controls');
	if (manual_controls) {
		manual_controls.style.display = 'none';
	}
}

// Handlers for drag 'n' drop
function drop_handler(ev) {
	ev.preventDefault();
	for (var i = 0; i < ev.dataTransfer.items.length; ++i) {
		if (ev.dataTransfer.items[i].kind === 'file') {
			let file = {
				path: window.ipc_bridge.path_for_file(ev.dataTransfer.items[i].getAsFile())
			};

			set_text('statustext', 'Loading file ' + file.path);
			window.ipc_bridge.load_file(file.path, manual_game_dir, handle_file_load);
		}
	}
}

function drag_handler(ev) {
	ev.preventDefault();
	ev.stopPropagation();
}

function click_handler(ev) {
	window.ipc_bridge.open_file(manual_game_dir, handle_file_load);
}

function game_dir_handler(ev) {
	window.ipc_bridge.select_game_dir((dir_path) => {
		if (dir_path) {
			manual_game_dir = dir_path;
			set_text('selected_dir', 'Game dir: ' + dir_path);
		}
	});
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
	window.addEventListener('DOMContentLoaded', (event) => {
		// Enable drag 'n' drop
		let dropzone = document.getElementById('receive_file');
		if (dropzone) {
			dropzone.addEventListener('drop', drop_handler);
			dropzone.addEventListener('dragover', drag_handler);
			dropzone.addEventListener('click', click_handler);
		}

		// Enable manual game directory selection
		let dir_btn = document.getElementById('dir_button');
		if (dir_btn) {
			dir_btn.addEventListener('click', game_dir_handler);
		}

		// Write the footer
		if (window.ipc_bridge && typeof window.ipc_bridge.version === 'function') {
			const version = window.ipc_bridge.version();
			let footer = document.getElementById('footer');
			if (footer) {
				footer.textContent = 'RPGMaker Save Editor v' + version;
			}
		}
	});
}

if (typeof module !== 'undefined' && module.exports) {
	module.exports = {
		build_sections,
		character_item,
		get_rm_arr,
		load_array_section,
		section,
		value_item,
		handle_file_load,
		handle_save,
		is_rgss_path,
		set_ruby_client
	};
}
