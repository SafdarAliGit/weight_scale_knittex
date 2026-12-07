// Weight Scale Knittex — Purchase Receipt
// - Weights child table -> Total Weight (sum of weight)
// - Selecting an item_code copies Total Weight into that row's qty
// - "Get Weight" button (above Weights table) reads the serial scale and adds a
//   row per click; the row-level button re-weighs that row

// ---------- totaling ----------
function wsk_calculate_total_weight(frm) {
	let total = 0;
	(frm.doc.weights || []).forEach((row) => {
		total += flt(row.weight);
	});
	frm.set_value("total_weight", flt(total, precision("total_weight")));
}

// ---------- copy total -> qty ----------
function wsk_copy_total_to_qty(frm, cdt, cdn) {
	const row = locals[cdt][cdn];
	const total = flt(frm.doc.total_weight);
	if (!row || !row.item_code || total <= 0) return;

	// ERPNext's own item_code handler fetches item details (which resets qty);
	// wait for those requests to finish, then apply the weight.
	frappe.after_ajax(() => {
		const current = locals[cdt] && locals[cdt][cdn];
		if (current && current.item_code) {
			frappe.model.set_value(cdt, cdn, "qty", total);
		}
	});
}

// ---------- scale reading -> Weights rows ----------
// Puts the weight in the last empty row, otherwise appends a new row.
function wsk_add_weight_row(frm, value) {
	let row = (frm.doc.weights || []).slice(-1)[0];
	if (!row || flt(row.weight) > 0) {
		row = frm.add_child("weights");
	}
	frappe.model.set_value(row.doctype, row.name, "weight", value);
	frm.refresh_field("weights");
	frappe.show_alert({ message: __("Weight {0} added", [value]), indicator: "green" }, 3);
}

frappe.ui.form.on("Purchase Receipt", {
	get_weight(frm) {
		if (frm.doc.docstatus !== 0) return;
		wsk_scale.read((value) => wsk_add_weight_row(frm, value));
	},
	weights_add(frm) {
		wsk_calculate_total_weight(frm);
	},
	weights_remove(frm) {
		wsk_calculate_total_weight(frm);
	},
});

frappe.ui.form.on("Purchase Receipt Weight", {
	weight(frm) {
		wsk_calculate_total_weight(frm);
	},
	// re-weigh a specific row
	get_weight(frm, cdt, cdn) {
		wsk_scale.read((value) => {
			if (locals[cdt] && locals[cdt][cdn]) {
				frappe.model.set_value(cdt, cdn, "weight", value);
			}
		});
	},
});

frappe.ui.form.on("Purchase Receipt Item", {
	item_code(frm, cdt, cdn) {
		wsk_copy_total_to_qty(frm, cdt, cdn);
	},
});

// ---------- serial scale (same logic as weight_scale app) ----------
var wsk_scale = (function () {
	let port = null;
	let reader = null;
	let on_weight = null; // callback for the pending click
	let lastUpdate = 0;
	const throttleDelay = 3000;
	let weightLocked = true; // locked by default

	// STRICT parser: accepts ONLY + values
	function parseWeightFromString(data) {
		if (typeof data !== "string") return null;
		const match = data.match(/\+(\d+(\.\d+)?)/);
		return match ? parseFloat(match[1]) : null;
	}

	async function connectSerial() {
		if (!("serial" in navigator)) {
			frappe.msgprint(__("Web Serial is not supported in this browser. Use Chrome/Edge over HTTPS or localhost."));
			return;
		}
		try {
			if (port) return; // already connected
			port = await navigator.serial.requestPort();
			await port.open({ baudRate: 9600 });

			const textDecoder = new TextDecoderStream();
			port.readable.pipeTo(textDecoder.writable);
			reader = textDecoder.readable.getReader();

			readSerialData(); // start once
		} catch (error) {
			port = null;
		}
	}

	async function readSerialData() {
		while (true) {
			try {
				const { value, done } = await reader.read();
				if (done) break;

				// Ignore stream when locked
				if (weightLocked) continue;

				const floatValue = parseWeightFromString(value);
				if (floatValue === null || floatValue <= 0) continue;

				const now = Date.now();
				if (now - lastUpdate < throttleDelay) continue;
				lastUpdate = now;

				weightLocked = true; // lock after first valid value
				if (on_weight) {
					const cb = on_weight;
					on_weight = null;
					cb(flt(floatValue, 2));
				}
			} catch {
				break;
			}
		}
		// stream ended (scale unplugged / error): release so next click reconnects
		try { await reader.cancel(); } catch (e) {}
		try { await port.close(); } catch (e) {}
		reader = null;
		port = null;
	}

	return {
		// one click = one reading, passed to callback
		read(callback) {
			on_weight = callback;
			lastUpdate = 0;
			weightLocked = false; // unlock for this click
			connectSerial();
		},
	};
})();
