app_name = "weight_scale_knittex"
app_title = "Weight Scale Knittex"
app_publisher = "Safdar Ali"
app_description = "Weight scale for Purchase Receipt (Knittex)"
app_email = "safdar211@gmail.com"
app_license = "mit"

required_apps = ["frappe/erpnext"]

doctype_js = {
	"Purchase Receipt": "public/js/purchase_receipt.js",
}

doc_events = {
	"Purchase Receipt": {
		"validate": "weight_scale_knittex.events.purchase_receipt.set_total_weight",
	},
}
