/* Libro de Reclamaciones virtual — envía la hoja a /api/store/claim. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var form = $("rc-form");
  if (!form) return;

  $("rc-date").textContent = new Date().toLocaleDateString("es-PE", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Lima" });
  $("rc-minor").addEventListener("change", function () { $("rc-guardian").hidden = !this.checked; });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("rc-error");
    var btn = $("rc-submit");
    err.hidden = true;
    var body = {
      name: $("rc-name").value, docType: $("rc-doctype").value, docNumber: $("rc-docnum").value,
      address: $("rc-address").value, email: $("rc-email").value, phone: $("rc-phone").value,
      isMinor: $("rc-minor").checked, guardianName: $("rc-gname").value,
      guardianDocType: $("rc-gdoctype").value, guardianDocNumber: $("rc-gdocnum").value,
      itemKind: $("rc-itemkind").value, itemDesc: $("rc-item").value, amount: $("rc-amount").value,
      kind: (form.querySelector("input[name=kind]:checked") || {}).value,
      detail: $("rc-detail").value, request: $("rc-request").value
    };
    btn.disabled = true;
    fetch("/api/store/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (r) {
        if (!r.ok) throw new Error(r.d.message || "No pudimos enviar tu hoja. Intenta de nuevo.");
        $("rc-number").textContent = "Hoja N.º " + r.d.number;
        form.hidden = true;
        $("rc-done").hidden = false;
        window.scrollTo(0, 0);
      })
      .catch(function (ex) { err.textContent = ex.message || "No pudimos enviar tu hoja."; err.hidden = false; btn.disabled = false; });
  });
})();
