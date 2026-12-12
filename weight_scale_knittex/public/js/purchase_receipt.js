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

// ---------- serial scale ----------
// Serial data arrives in arbitrary chunks (a reading like "+0012.34kg\r\n" can be
// split as "+00" / "12.34kg\r\n"), so chunks are buffered and parsed per line.
var wsk_scale = (function () {
	const BAUD_RATE = 9600;
	const READ_TIMEOUT = 10000; // ms to wait for a reading after a click
	const LINE_SPLIT = /[\r\n\x02\x03]+/; // CR / LF / STX / ETX terminate a reading
	const MAX_BUFFER = 256;

	let port = null;
	let reader = null;
	let connecting = false;
	let buffer = "";
	let on_weight = null; // callback for the pending click
	let timer = null;

	// first number on the line, e.g. "+0012.34kg", "ST,GS,+  12.34 kg", "  12.34kg";
	// negative readings are rejected
	function parse_weight(line) {
		const match = line.match(/([+-])?\s*(\d+(?:\.\d+)?)/);
		if (!match || match[1] === "-") return null;
		const value = parseFloat(match[2]);
		return value > 0 ? value : null;
	}

	function deliver(value) {
		if (!on_weight) return;
		const cb = on_weight;
		on_weight = null;
		clearTimeout(timer);
		cb(flt(value, 2));
	}

	function handle_chunk(chunk) {
		buffer += chunk;
		const parts = buffer.split(LINE_SPLIT);
		buffer = parts.pop(); // incomplete tail, wait for the rest
		if (buffer.length > MAX_BUFFER) buffer = buffer.slice(-MAX_BUFFER);
		if (!on_weight) return; // nobody asked: discard
		for (const line of parts) {
			const value = parse_weight(line);
			if (value !== null) {
				deliver(value);
				return;
			}
		}
	}

	function error_message(error) {
		switch (error && error.name) {
			case "NotFoundError": // user closed the port chooser
				return null;
			case "InvalidStateError":
				return __("The scale port is already in use. Close other tabs/apps using the scale and try again.");
			case "SecurityError":
				return __("Access to the serial port is blocked on this site (check HTTPS and the server's Permissions-Policy header).");
			case "NetworkError":
				return __("Could not open the scale port. Check the cable and that no other program is using it.");
			default:
				return __("Scale error: {0}", [(error && error.message) || error]);
		}
	}

	async function connect() {
		if (port || connecting) return;
		connecting = true;
		try {
			port = await navigator.serial.requestPort();
			await port.open({ baudRate: BAUD_RATE });
			const decoder = new TextDecoderStream();
			port.readable.pipeTo(decoder.writable).catch(() => {});
			reader = decoder.readable.getReader();
			buffer = "";
			read_loop(); // runs until the port closes
		} catch (error) {
			if (port) {
				try { await port.close(); } catch (e) {}
			}
			port = null;
			reader = null;
			fail(error_message(error));
		} finally {
			connecting = false;
		}
	}

	async function read_loop() {
		try {
			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value) handle_chunk(value);
			}
		} catch (e) {
			console.warn("Weight scale read stopped", e);
		}
		// stream ended (scale unplugged / error): release so next click reconnects
		try { await reader.cancel(); } catch (e) {}
		try { await port.close(); } catch (e) {}
		reader = null;
		port = null;
		if (on_weight) fail(__("Scale disconnected. Click Get Weight to reconnect."));
	}

	function fail(message) {
		on_weight = null;
		clearTimeout(timer);
		if (message) frappe.msgprint({ title: __("Weight Scale"), message, indicator: "red" });
	}

	return {
		// one click = one reading, passed to callback
		read(callback) {
			if (!("serial" in navigator)) {
				frappe.msgprint(__("Web Serial is not supported here. Use Chrome/Edge and open the site over HTTPS (or localhost)."));
				return;
			}
			on_weight = callback;
			buffer = "";
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (on_weight) fail(__("No reading received from the scale. Check the scale is on, stable and sending data."));
			}, READ_TIMEOUT);
			connect(); // requestPort must run inside the click, so no await before it
		},
	};
})();
