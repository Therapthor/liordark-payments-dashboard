/* Manguito Pro — ideas para empezar, por tema. Las [partes entre corchetes] quedan
   seleccionadas al tocar la idea, para escribir encima. Los `id` los usa el correo de
   primeros pasos (…/manguito/?idea=cv): no cambiarlos sin cambiar ese correo
   (src/services/manguito-primeros-pasos.service.ts). */
(() => {
  "use strict";
  const CATS = [
    { id: "top", name: "✨ Populares" }, { id: "estudio", name: "🎓 Estudio" }, { id: "trabajo", name: "💼 Trabajo" },
    { id: "negocio", name: "🏪 Mi negocio" }, { id: "imagen", name: "🎨 Imágenes" }, { id: "archivos", name: "📎 Mis archivos" }, { id: "dia", name: "🏠 Día a día" },
  ];
  // [tema(s), título, detalle, mensaje, id, adjuntar]
  const LIST = [
    ["top estudio", "📚 Resume un tema", "Claro y corto", "Resúmeme el tema [tema] en puntos claros, con un ejemplo fácil y 5 preguntas para repasar.", "resumen"],
    ["top trabajo", "📄 Arma mi CV", "Te lo da en Word", "Ayúdame a armar mi CV en Word. Hazme primero las preguntas que necesites, de a pocas.", "cv"],
    ["top negocio", "📈 Vender más", "Ideas para tu negocio", "Dame 10 ideas concretas para vender más en mi negocio de [rubro], con poco presupuesto y ordenadas por cuál hacer primero.", "vender"],
    ["top archivos", "📎 Analiza un archivo", "PDF, Word, Excel, foto…", "Revisa este archivo y dime lo más importante.", "analiza", 1],
    ["top dia", "✍️ Mejora un texto", "Ortografía y tono", "Corrige la ortografía y mejora este texto, sin cambiar lo que quiero decir: [pega aquí tu texto]"],
    ["top estudio", "💡 Explícame algo", "Lo difícil, en simple", "Explícame [tema] como si tuviera 12 años, con un ejemplo de la vida diaria."],
    ["top negocio", "💬 Responde a un cliente", "Amable y que venda", "Un cliente me escribió esto: «[mensaje]». Escríbeme una respuesta amable y corta que lo anime a comprar."],
    ["top trabajo", "📊 Crea un Excel", "Con fórmulas", "Crea un Excel para controlar mis ingresos y gastos del mes, con totales y categorías."],

    ["estudio", "🧮 Resuelve un ejercicio", "Paso a paso", "Resuelve este ejercicio paso a paso y explícame cada paso: [ejercicio]"],
    ["estudio", "📸 Ejercicio en foto", "Sácale foto y súbela", "Resuelve el ejercicio de la foto paso a paso y explícame por qué se hace así.", "", 1],
    ["estudio", "🎤 Exposición", "Diapositivas y qué decir", "Prepárame una exposición de 5 minutos sobre [tema]: qué poner en cada diapositiva y qué decir."],
    ["estudio", "📝 Ensayo", "Con introducción y cierre", "Escribe un ensayo de una página sobre [tema], con introducción, desarrollo y conclusión, en Word."],
    ["estudio", "❓ Examen de práctica", "Te corrige", "Hazme un examen de práctica de [curso] con 10 preguntas, una por una, y corrígeme cada respuesta."],
    ["estudio", "🗓️ Plan de estudio", "Hasta tu examen", "Tengo examen de [curso] en [días] días. Hazme un plan de estudio diario de 1 hora."],
    ["estudio", "🇺🇸 Practicar inglés", "Conversa y te corrige", "Quiero practicar inglés nivel [básico]. Conversa conmigo con frases cortas y corrige mis errores en español."],

    ["trabajo", "✉️ Carta formal", "Lista para imprimir", "Redacta una carta formal en Word para [motivo], dirigida a [quién]."],
    ["trabajo", "📧 Correo de trabajo", "Claro y respetuoso", "Escribe un correo de trabajo para [pedir algo], respetuoso y corto."],
    ["trabajo", "🎙️ Entrevista de trabajo", "Practica conmigo", "Hazme una entrevista de trabajo para el puesto de [puesto]: una pregunta a la vez, y dime cómo mejorar cada respuesta."],
    ["trabajo", "📋 Informe", "Ordenado, en Word", "Convierte estas notas en un informe ordenado en Word: [pega tus notas]"],
    ["trabajo", "🧾 Cotización", "En Word o PDF", "Hazme una cotización en Word para [servicio], con detalle, precios, total y condiciones."],
    ["trabajo", "🔢 Fórmula de Excel", "Dime qué necesitas", "¿Qué fórmula de Excel uso para [lo que quieres calcular]? Explícame cómo ponerla."],

    ["negocio", "📱 Publicaciones", "Para una semana", "Escribe 7 publicaciones para redes de mi negocio de [rubro], una por día, cortas y con llamada a la acción."],
    ["negocio", "🏷️ ¿A cuánto lo vendo?", "Costo y ganancia", "Mi producto me cuesta S/ [costo] y quiero ganar [30]%. Calcula a cuánto venderlo y cuánto gano por 10, 50 y 100 unidades."],
    ["negocio", "🧠 Nombre para mi negocio", "Con eslogan", "Dame 15 nombres cortos para un negocio de [rubro], con un eslogan para cada uno."],
    ["negocio", "🛍️ Describe un producto", "Que dé ganas de comprar", "Escribe una descripción que venda para [producto]: beneficios, detalles y un cierre."],
    ["negocio", "🎬 Guion para TikTok", "30 segundos", "Escribe un guion de 30 segundos para TikTok sobre [producto], con gancho en los primeros 3 segundos."],
    ["negocio", "😡 Cliente molesto", "Cómo responderle", "Un cliente está molesto por [problema]. Escríbeme una respuesta tranquila que lo solucione."],
    ["negocio", "📦 Control de inventario", "En Excel", "Crea un Excel de inventario con entradas, salidas, stock actual y alerta de poco stock."],

    ["imagen", "✂️ Logo", "Para tu negocio", "Crea un logo moderno para mi negocio de [rubro] llamado «[nombre]»."],
    ["imagen", "📣 Afiche", "Ofertas y anuncios", "Crea un afiche vertical para [mi negocio] con el texto «[Sábado 2x1]»."],
    ["imagen", "📸 Foto de producto", "Lista para publicar", "Crea una foto profesional de [producto] sobre madera, con luz cálida y fondo desenfocado."],
    ["imagen", "🎂 Tarjeta", "Cumpleaños y saludos", "Crea una imagen de tarjeta de cumpleaños alegre con el texto «Feliz día, [nombre]»."],
    ["imagen", "🐶 Dibujo", "Lo que imagines", "Crea un dibujo tierno de [un perrito con lentes] en estilo caricatura."],
    ["imagen", "🖼️ Fondo de pantalla", "Para tu celular", "Crea una imagen vertical de fondo de pantalla con [un atardecer en la playa]."],

    ["archivos", "📑 Resume un PDF", "Lo importante primero", "Resume este documento: primero lo más importante y después los detalles.", "", 1],
    ["archivos", "📜 Revisa un contrato", "Qué cuidar antes de firmar", "Lee este contrato y dime en simple a qué me obliga, qué riesgos tiene y qué preguntar antes de firmar.", "", 1],
    ["archivos", "📊 Analiza un Excel", "Totales y qué mejorar", "Analiza este Excel: dame los totales, lo que más llama la atención y qué mejorarías.", "", 1],
    ["archivos", "🔤 Foto a texto", "Para copiar y pegar", "Pasa a texto todo lo que dice esta imagen, respetando el orden.", "", 1],
    ["archivos", "🌎 Traduce un archivo", "Al español", "Traduce este documento al español, sin perder el formato.", "", 1],
    ["archivos", "✅ Corrige mi trabajo", "Y dime qué falta", "Corrige este trabajo: ortografía, orden de ideas y qué le falta para sacar mejor nota.", "", 1],

    ["dia", "🍲 ¿Qué cocino?", "Con lo que tienes", "Tengo [pollo, arroz y tomate]. Dame 3 recetas fáciles con eso, con pasos y tiempo."],
    ["dia", "💰 Ordena mi plata", "Presupuesto del mes", "Gano S/ [monto] al mes. Hazme un presupuesto sencillo y dime cuánto puedo ahorrar."],
    ["dia", "🏋️ Rutina de ejercicio", "En casa", "Hazme una rutina de ejercicio en casa de [20] minutos, sin equipos, para toda la semana."],
    ["dia", "✈️ Planea un viaje", "Día por día", "Planea un viaje de [3] días a [Cusco] con presupuesto de S/ [monto]."],
    ["dia", "🎁 ¿Qué regalo?", "Según la persona", "Dame 10 ideas de regalo para [mi mamá], con presupuesto de S/ [100]."],
    ["dia", "💌 Mensaje especial", "Para alguien querido", "Escribe un mensaje bonito para [quién] por [motivo], sincero y corto."],
    ["dia", "🧸 Cuento para niños", "Con enseñanza", "Cuéntame un cuento corto para un niño de [5] años sobre [un dragón que no sabía volar]."],
    ["dia", "🤔 Ayúdame a decidir", "Pros y contras", "Estoy entre [opción 1] y [opción 2]. Compáralas en una tabla y dime cuál me conviene y por qué."],
  ].map(([cats, title, sub, prompt, id, attach]) => ({ cats: cats.split(" "), title, sub, prompt, id: id || "", attach: !!attach }));

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const PAGE = 4;
  let cat = "top", page = 0;

  function paint(animate) {
    const chips = document.getElementById("mg-ideas"), box = document.getElementById("mg-sugg");
    if (!chips || !box) return;
    if (!chips.childElementCount) chips.innerHTML = CATS.map(c => `<button type="button" role="tab" data-cat="${c.id}">${esc(c.name)}</button>`).join("");
    for (const b of chips.children) b.setAttribute("aria-selected", b.dataset.cat === cat ? "true" : "false");
    const list = LIST.filter(i => i.cats.includes(cat)), pages = Math.ceil(list.length / PAGE);
    page %= pages;
    // La última página se completa con las primeras: siempre se ven 4.
    const show = Array.from({ length: Math.min(PAGE, list.length) }, (_, i) => list[(page * PAGE + i) % list.length]);
    box.innerHTML = show.map(i => `<button type="button" data-idea="${LIST.indexOf(i)}"><b>${esc(i.title)}</b><span>${esc(i.sub)}</span></button>`).join("") +
      (pages > 1 ? `<button type="button" class="mg-ideas-more" data-more>🔀 Más ideas</button>` : "");
    box.classList.toggle("mg-ideas-in", !!animate);
    if (animate) { box.style.animation = "none"; void box.offsetWidth; box.style.animation = ""; }
  }

  /** Pone el texto en la caja y deja seleccionada la primera parte por completar. */
  function fill(prompt, input) {
    input.value = prompt;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
    const a = prompt.indexOf("["), b = prompt.indexOf("]", a);
    if (a >= 0 && b > a) input.setSelectionRange(a, b + 1); else input.setSelectionRange(prompt.length, prompt.length);
  }

  window.MangoIdeas = {
    list: LIST, cats: CATS, fill,
    bind(input, attach) {
      paint();
      document.getElementById("mg-ideas").addEventListener("click", e => {
        const b = e.target.closest("[data-cat]"); if (!b) return;
        cat = b.dataset.cat; page = 0; paint(true);
        b.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
      });
      document.getElementById("mg-sugg").addEventListener("click", e => {
        if (e.target.closest("[data-more]")) { page++; paint(true); return; }
        const b = e.target.closest("[data-idea]"); if (!b) return;
        const i = LIST[Number(b.dataset.idea)];
        fill(i.prompt, input);
        if (i.attach) attach();
      });
    },
    byId: id => LIST.find(i => i.id && i.id === id) || null,
  };
})();
