from frappe.utils import flt


def set_total_weight(doc, method=None):
	"""Keep Total Weight in sync with the Weights table (covers API / import / duplicate)."""
	doc.total_weight = flt(
		sum(flt(row.weight) for row in (doc.get("weights") or [])),
		doc.precision("total_weight"),
	)
