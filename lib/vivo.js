import { leerFichero, analizarCsv, normalizar, listarCarpeta } from "./gh.js";

/**
 * Recalcula el estado con los datos que hay AHORA en el repo, sin esperar a que
 * el workflow regenere estado.json. Mismos nombres de campo que estado.json.
 * Si algo falla, devuelve null y /api/estado sirve el estado.json generado.
 */

const DIAS_MARGO = 3;

function num(valor) {
  const n = Number(String(valor ?? "").replace(",", ".").replace(/\s/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function redondear(n) {
  return Math.round(n * 100) / 100;
}

function filas(texto) {
  const m = analizarCsv(texto || "");
  if (!m.length) return { cabecera: [], datos: [] };
  const cabecera = m[0].map((c) => normalizar(c));
  return { cabecera, datos: m.slice(1) };
}

function campo(cabecera, fila, nombre) {
  const i = cabecera.indexOf(normalizar(nombre));
  return i === -1 ? "" : (fila[i] || "").trim();
}

function hoyIso() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
}

function diasDesde(fechaIso) {
  const f = new Date(`${fechaIso}T12:00:00Z`);
  if (Number.isNaN(f.getTime())) return 999;
  return Math.round((Date.now() - f.getTime()) / 86400000);
}

export async function estadoVivo(base) {
  try {
    const [configF, cuotasF, gastosF, otrosF, sinF, marcasF, botesLista] = await Promise.all([
      leerFichero("config.json"),
      leerFichero("datos/cuotas.csv"),
      leerFichero("datos/gastos.csv"),
      leerFichero("datos/otros_ingresos.csv"),
      leerFichero("datos/extractos.csv"),
      leerFichero("datos/marcas.csv"),
      listarCarpeta("botes").catch(() => null),
    ]);
    if (!configF) return null;

    const config = JSON.parse(configF.texto);
    const miembros = (config.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
    const cuotaBase = config.cuota_mensual === undefined ? null : redondear(Number(config.cuota_mensual));
    const propias = {};
    for (const [k, v] of Object.entries(config.cuotas_por_persona || {})) propias[normalizar(k)] = redondear(Number(v));
    const cuotaDe = (nombre) => (propias[normalizar(nombre)] !== undefined ? propias[normalizar(nombre)] : cuotaBase);
    const mesId = (base && base.mes && base.mes.id) || hoyIso().slice(0, 7);

    const cuotas = filas(cuotasF ? cuotasF.texto : "");
    const gastos = filas(gastosF ? gastosF.texto : "");
    const otros = filas(otrosF ? otrosF.texto : "");
    const sin = filas(sinF ? sinF.texto : "");
    const marcas = filas(marcasF ? marcasF.texto : "");

    const saldoInicial = redondear(Number(config.saldo_inicial || 0));
    const totalCuotas = redondear(cuotas.datos.reduce((s, f) => s + num(campo(cuotas.cabecera, f, "importe")), 0));
    const listaGastos = gastos.datos.map((f) => ({
      fecha: campo(gastos.cabecera, f, "fecha"),
      concepto: campo(gastos.cabecera, f, "concepto"),
      importe: redondear(num(campo(gastos.cabecera, f, "importe"))),
      pagado_por: campo(gastos.cabecera, f, "pagado_por"),
      nota: campo(gastos.cabecera, f, "nota"),
    }));
    const totalGastos = redondear(listaGastos.reduce((s, g) => s + g.importe, 0));
    const totalOtros = redondear(otros.datos.reduce((s, f) => s + num(campo(otros.cabecera, f, "importe")), 0));
    // Extractos: el registro de todos los movimientos del banco. Los de entrada sin categoría
    // (o ignorados) son los que la peña puede reclamar; lo personal no sale nunca de aquí.
    const todosExtractos = sin.datos.map((f) => ({
      id: campo(sin.cabecera, f, "id"),
      fecha: campo(sin.cabecera, f, "fecha"),
      hora: campo(sin.cabecera, f, "hora"),
      importe: redondear(num(campo(sin.cabecera, f, "importe"))),
      saldo: campo(sin.cabecera, f, "saldo"),
      direccion: normalizar(campo(sin.cabecera, f, "direccion")) || "entrada",
      concepto: campo(sin.cabecera, f, "concepto"),
      categoria: normalizar(campo(sin.cabecera, f, "categoria")),
      destino: campo(sin.cabecera, f, "destino"),
      propuesta: normalizar(campo(sin.cabecera, f, "propuesta")),
      quien: campo(sin.cabecera, f, "quien"),
      cuando: campo(sin.cabecera, f, "cuando"),
      reparto: campo(sin.cabecera, f, "reparto"),
    }));
    const listaSin = todosExtractos
      .filter((e) => e.direccion === "entrada" && ["", "ignorado"].includes(e.categoria))
      .map((e) => ({ id: e.id, fecha: e.fecha, hora: e.hora, importe: e.importe }));
    const totalSin = redondear(listaSin.reduce((s, x) => s + x.importe, 0));
    // Ignorados: el ingreso sigue contando en el saldo, pero la página lo aparta.
    const mapaIgnorados = {};
    for (const e of todosExtractos) {
      if (e.categoria === "ignorado") mapaIgnorados[(e.id || "").trim()] = { por: e.quien, el: e.cuando };
    }
    const devolucionesF = await leerFichero("datos/devoluciones.csv").catch(() => null);
    const devoluciones = filas(devolucionesF ? devolucionesF.texto : "");
    const listaDevoluciones = devoluciones.datos.map((f) => ({
      fecha: campo(devoluciones.cabecera, f, "fecha"),
      persona: campo(devoluciones.cabecera, f, "persona"),
      importe: redondear(num(campo(devoluciones.cabecera, f, "importe"))),
      concepto: campo(devoluciones.cabecera, f, "concepto"),
      medio: campo(devoluciones.cabecera, f, "medio"),
      apuntado_por: campo(devoluciones.cabecera, f, "apuntado_por"),
      nota: campo(devoluciones.cabecera, f, "nota"),
      gasto: campo(devoluciones.cabecera, f, "gasto"),
    }));
    const totalDevoluciones = redondear(listaDevoluciones.reduce((s, d) => s + d.importe, 0));
    // Devoluciones enganchadas a un gasto concreto (columna `gasto`), para saber qué queda por devolver.
    const claveGasto = (g) =>
      [g.fecha || "", normalizar(g.que || g.concepto || ""), Number(g.importe || 0).toFixed(2), normalizar(g.puesto_por || g.pagado_por || "")].join("|");
    const fnv = (txt) => {
      let h = 2166136261;
      for (let i = 0; i < txt.length; i++) {
        h ^= txt.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
      return h.toString(16).padStart(8, "0");
    };
    const idGasto = (g) => "g-" + fnv(claveGasto(g));
    const devolucionesPorGasto = {};
    for (const d of listaDevoluciones) {
      const k = (d.gasto || "").trim();
      if (!k) continue;
      (devolucionesPorGasto[k] = devolucionesPorGasto[k] || []).push(d);
    }

    // El saldo se ancla al último saldo que dijo el banco en un SMS y se le suman los movimientos de después.
    const conSigno = (e) => (e.direccion === "salida" ? -1 : 1) * e.importe;
    const saldos = todosExtractos.map((e, i) => ({ i, e })).filter(({ e }) => String(e.saldo ?? "").trim() !== "");
    let descuadres = [];
    let saldoAncla = null;
    let saldo;
    if (saldos.length) {
      const ultimo = saldos[saldos.length - 1];
      const saldoUltimo = redondear(num(ultimo.e.saldo));
      const fechaAncla = ultimo.e.fecha || "";
      const despues = redondear(todosExtractos.slice(ultimo.i + 1).reduce((s, e) => s + conSigno(e), 0));
      // Un gasto que además salió por el banco (extracto de salida) es el mismo dinero: no se resta dos veces.
      const gastosEnlazados = new Set(todosExtractos.filter((e) => e.categoria === "gasto").map((e) => (e.destino || "").trim()));
      const salidasBanco = new Set(todosExtractos.filter((e) => e.direccion === "salida").map((e) => `${e.fecha}|${e.importe.toFixed(2)}`));
      const gastoYaEnBanco = (f) => {
        const g = {
          fecha: campo(gastos.cabecera, f, "fecha"),
          concepto: campo(gastos.cabecera, f, "concepto"),
          importe: num(campo(gastos.cabecera, f, "importe")),
          pagado_por: campo(gastos.cabecera, f, "pagado_por"),
        };
        if (gastosEnlazados.has(idGasto(g))) return true;
        return salidasBanco.has(`${g.fecha}|${redondear(g.importe).toFixed(2)}`);
      };
      const gastosDespues = redondear(gastos.datos
        .filter((f) => (campo(gastos.cabecera, f, "fecha") || "") >= fechaAncla && !gastoYaEnBanco(f))
        .reduce((s, f) => s + num(campo(gastos.cabecera, f, "importe")), 0));
      const devolDespues = redondear(listaDevoluciones
        .filter((d) => (d.fecha || "") >= fechaAncla)
        .reduce((s, d) => s + d.importe, 0));
      saldo = redondear(saldoUltimo + despues - gastosDespues - devolDespues);
      saldoAncla = { id: ultimo.e.id, fecha: fechaAncla, saldo: saldoUltimo };
      // Si el banco vuelve a decir un saldo, se comprueba que cuadre con lo apuntado.
      for (let k = 1; k < saldos.length; k++) {
        const prev = saldos[k - 1];
        const ahora = saldos[k];
        const esperado = redondear(num(prev.e.saldo) + todosExtractos.slice(prev.i + 1, ahora.i + 1).reduce((s, e) => s + conSigno(e), 0));
        const real = redondear(num(ahora.e.saldo));
        if (Math.abs(esperado - real) > 0.005) {
          descuadres.push({ desde: prev.e.id, hasta: ahora.e.id, esperado, real, diferencia: redondear(real - esperado) });
        }
      }
    } else {
      // Sin ningún saldo del banco, se calcula con lo que hay apuntado.
      const totalEntradas = redondear(todosExtractos
        .filter((e) => e.direccion === "entrada" && e.categoria !== "personal")
        .reduce((s, e) => s + e.importe, 0));
      const cuotasSinExtracto = cuotas.datos.filter((f) => !normalizar(campo(cuotas.cabecera, f, "nota")).startsWith("extracto:"));
      const totalCuotasSaldo = redondear(cuotasSinExtracto.reduce((s, f) => s + num(campo(cuotas.cabecera, f, "importe")), 0));
      const gastosEnlazados2 = new Set(todosExtractos.filter((e) => e.categoria === "gasto").map((e) => (e.destino || "").trim()));
      const salidasBanco2 = new Set(todosExtractos.filter((e) => e.direccion === "salida").map((e) => `${e.fecha}|${e.importe.toFixed(2)}`));
      const gastosSueltos = redondear(gastos.datos
        .filter((f) => {
          const g = {
            fecha: campo(gastos.cabecera, f, "fecha"),
            concepto: campo(gastos.cabecera, f, "concepto"),
            importe: num(campo(gastos.cabecera, f, "importe")),
            pagado_por: campo(gastos.cabecera, f, "pagado_por"),
          };
          if (gastosEnlazados2.has(idGasto(g))) return false;
          return !salidasBanco2.has(`${g.fecha}|${redondear(g.importe).toFixed(2)}`);
        })
        .reduce((s, f) => s + num(campo(gastos.cabecera, f, "importe")), 0));
      saldo = redondear(saldoInicial + totalCuotasSaldo + totalOtros + totalEntradas - gastosSueltos - totalDevoluciones);
    }

    // --- cuota del mes que se está cobrando
    const delMes = cuotas.datos.filter((f) => campo(cuotas.cabecera, f, "mes") === mesId);
    const pagadoPor = {};
    for (const f of delMes) {
      const k = normalizar(campo(cuotas.cabecera, f, "persona"));
      pagadoPor[k] = redondear((pagadoPor[k] || 0) + num(campo(cuotas.cabecera, f, "importe")));
    }
    const cobradoMes = redondear(delMes.reduce((s, f) => s + num(campo(cuotas.cabecera, f, "importe")), 0));

    const avisosCuota = { recientes: [], vencidos: [] };
    for (const f of marcas.datos) {
      if (normalizar(campo(marcas.cabecera, f, "estado")) !== "sin_confirmar") continue;
      if (normalizar(campo(marcas.cabecera, f, "ambito")) !== "cuota") continue;
      if (campo(marcas.cabecera, f, "periodo") !== mesId) continue;
      const persona = campo(marcas.cabecera, f, "persona");
      const clave = normalizar(persona);
      const cuota = cuotaDe(persona) || 0;
      if ((pagadoPor[clave] || 0) + 0.005 >= cuota) continue;
      const dias = diasDesde(campo(marcas.cabecera, f, "fecha"));
      (dias <= DIAS_MARGO ? avisosCuota.recientes : avisosCuota.vencidos).push([persona, dias]);
    }

    let pendiente = 0;
    const listaMiembros = miembros.map((m) => {
      const clave = normalizar(m);
      const cuota = cuotaDe(m) || 0;
      const pagado = pagadoPor[clave] || 0;
      const debe = Math.max(0, redondear(cuota - pagado));
      pendiente = redondear(pendiente + debe);
      let estado = "pendiente";
      if (cuota > 0 && pagado + 0.005 >= cuota) estado = "pagado";
      else if (pagado > 0) estado = "a_medias";
      else if (avisosCuota.recientes.some(([n]) => normalizar(n) === clave)) estado = "avisado";
      else if (avisosCuota.vencidos.some(([n]) => normalizar(n) === clave)) estado = "avisado_vencido";
      return { nombre: m, nombre_completo: m, cuota, pagado, debe, estado };
    });

    // --- botes, leídos del repo tal como están ahora
    const ficheros = (botesLista || []).filter((n) => typeof n === "string" && n.endsWith(".json") && !n.startsWith("_"));
    const listaBotes = [];
    const lecturas = await Promise.all(
      ficheros.map(async (nombre) => {
        const [ficha, pagos] = await Promise.all([
          leerFichero(`botes/${nombre}`).catch(() => null),
          leerFichero(`botes/${nombre.replace(/\.json$/, ".csv")}`).catch(() => null),
        ]);
        return { nombre, ficha, pagos };
      })
    );

    for (const { nombre, ficha, pagos } of lecturas) {
      if (!ficha) continue;
      let meta;
      try {
        meta = JSON.parse(ficha.texto);
      } catch {
        continue;
      }
      const estadoBote = (meta.estado || (meta.cerrado ? "cerrado" : "abierto")).toString().toLowerCase();
      if (meta.borrador || estadoBote === "descartado" || estadoBote === "borrador") continue;

      const dentro = (meta.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
      const gastosBote = Array.isArray(meta.gastos) ? meta.gastos : [];
      const paga = {};
      for (const [k, v] of Object.entries(meta.paga || {})) paga[normalizar(k)] = v;
      const peso = (m) => {
        const v = paga[normalizar(m)];
        if (typeof v === "number") return v;
        const t = String(v || "normal").toLowerCase();
        return t === "doble" ? 2 : t === "mitad" ? 0.5 : 1;
      };

      const toca = {};
      const puesto = {};
      const puestoFuera = {};
      dentro.forEach((m) => { toca[normalizar(m)] = 0; puesto[normalizar(m)] = 0; });
      for (const g of gastosBote) {
        const importe = redondear(num(g.importe));
        const para = g.para && g.para !== "todos" ? (Array.isArray(g.para) ? g.para : [g.para]).map((x) => normalizar(x)) : null;
        const participantes = para ? dentro.filter((m) => para.includes(normalizar(m))) : dentro;
        const suma = participantes.reduce((s, m) => s + peso(m), 0);
        if (suma > 0) {
          // Sin redondear en cada gasto: se redondea al final, si no el reparto se desvía un céntimo por línea.
          for (const m of participantes) toca[normalizar(m)] = toca[normalizar(m)] + (importe * peso(m)) / suma;
        }
        const quien = String(g.puesto_por || "").trim();
        if (quien && normalizar(quien) !== "cuenta") {
          if (puesto[normalizar(quien)] !== undefined) puesto[normalizar(quien)] = redondear(puesto[normalizar(quien)] + importe);
          else puestoFuera[quien] = redondear((puestoFuera[quien] || 0) + importe);
        }
      }

      const p = filas(pagos ? pagos.texto : "");
      const pagadoBote = {};
      let recaudado = 0;
      for (const f of p.datos) {
        const k = normalizar(campo(p.cabecera, f, "persona"));
        const importe = num(campo(p.cabecera, f, "importe"));
        pagadoBote[k] = redondear((pagadoBote[k] || 0) + importe);
        recaudado = redondear(recaudado + importe);
      }

      const sumaGastos = gastosBote.length ? redondear(gastosBote.reduce((s, g) => s + num(g.importe), 0)) : null;
      const coste = sumaGastos !== null ? sumaGastos : meta.coste_total !== undefined ? redondear(num(meta.coste_total)) : null;
      const objetivo = meta.objetivo !== undefined ? redondear(num(meta.objetivo)) : coste;
      const aportacion = meta.aportacion !== undefined ? redondear(num(meta.aportacion)) : (coste && dentro.length ? redondear(coste / dentro.length) : null);

      const detalle = dentro.map((m) => {
        const k = normalizar(m);
        const t = gastosBote.length ? redondear(toca[k] || 0) : (aportacion || 0);
        const puestoM = puesto[k] || 0;
        const pagadoM = pagadoBote[k] || 0;
        return {
          nombre: m,
          toca: redondear(t),
          ha_puesto: puestoM,
          importe_pagado: pagadoM,
          debe: redondear(t - puestoM - pagadoM),
          pagado: t > 0.005 && pagadoM + puestoM + 0.005 >= t,
          aportacion,
        };
      });
      // Avisos de pago sin confirmar de este bote: quien avisó y todavía debe su parte.
      const recientes = [];
      const vencidos = [];
      const idBote = nombre.replace(/\.json$/, "");
      for (const f of marcas.datos) {
        if (normalizar(campo(marcas.cabecera, f, "estado")) !== "sin_confirmar") continue;
        if (normalizar(campo(marcas.cabecera, f, "ambito")) !== normalizar(idBote)) continue;
        const persona = campo(marcas.cabecera, f, "persona");
        const d = detalle.find((x) => normalizar(x.nombre) === normalizar(persona));
        if (!d || d.debe <= 0.005) continue;
        const dias = diasDesde(campo(marcas.cabecera, f, "fecha"));
        (dias <= DIAS_MARGO ? recientes : vencidos).push([persona, dias]);
      }

      const faltan = detalle.filter((d) => d.debe > 0.005).map((d) => d.nombre);
      const pagan = detalle.filter((d) => d.debe <= 0.005).length;

      listaBotes.push({
        id: nombre.replace(/\.json$/, ""),
        nombre: meta.nombre || nombre.replace(/\.json$/, ""),
        estado: estadoBote,
        cerrado: estadoBote === "cerrado",
        objetivo,
        aportacion,
        coste_total: coste,
        recibo: meta.recibo || null,
        fecha: meta.fecha || null,
        miembros: dentro,
        gastos: gastosBote,
        recaudado,
        pagan,
        faltan,
        faltan_completos: faltan,
        miembros_detalle: detalle,
        puesto_fuera: Object.entries(puestoFuera).map(([n, i]) => ({ nombre: n, importe: i })),
        avisos: {
          recientes: recientes.length,
          vencidos: vencidos.length,
          aviso: vencidos.length ? "fuerte" : recientes.length ? "suave" : "ninguno",
          dias_margen: DIAS_MARGO,
        },
        avisados: recientes.map(([n]) => n),
        avisados_vencidos: vencidos.map(([n]) => n),
      });
    }

    const salida = JSON.parse(JSON.stringify(base || {}));
    salida.actualizado = hoyIso();
    salida.vivo = true;
    salida.mes = {
      ...(salida.mes || {}),
      id: mesId,
      cobrado: cobradoMes,
      pendiente,
      avisos: {
        recientes: avisosCuota.recientes.length,
        vencidos: avisosCuota.vencidos.length,
        aviso: avisosCuota.vencidos.length ? "fuerte" : avisosCuota.recientes.length ? "suave" : "ninguno",
        dias_margen: DIAS_MARGO,
      },
    };
    salida.saldo = saldo;
    salida.miembros = listaMiembros;
    salida.botes = listaBotes.sort((a, b) => (a.nombre || "").localeCompare(b.nombre || ""));
    const pendienteDevolver = [];
    salida.gastos = listaGastos.map((g) => {
      const ds = devolucionesPorGasto[claveGasto(g)] || [];
      const personas = ds.filter((d) => normalizar(d.persona) !== "libre").map((d) => ({ persona: d.persona, importe: d.importe }));
      const libreGasto = redondear(ds.filter((d) => normalizar(d.persona) === "libre").reduce((s, d) => s + d.importe, 0));
      const devuelto = redondear(personas.reduce((s, d) => s + d.importe, 0) + libreGasto);
      const id = idGasto(g);
      // Lo que alguien puso de su bolsillo se le devuelve: mientras no conste, el gasto está por devolver.
      const dePersona = !["", "cuenta", "libre"].includes(normalizar(g.pagado_por));
      const falta = dePersona ? redondear(g.importe - devuelto) : 0;
      if (falta > 0.005) pendienteDevolver.push({ gasto: id, a: g.pagado_por, importe: falta, que: g.concepto });
      return {
        ...g,
        id,
        por_devolver: personas,
        libre: libreGasto,
        devuelto,
        estado: falta > 0.005 ? "por_devolver" : ds.length ? "devuelto" : "",
        devuelto_el: ds.length ? ds[ds.length - 1].fecha : "",
      };
    });
    salida.por_devolver = pendienteDevolver;
    salida.libre = redondear(saldo - pendienteDevolver.reduce((s, d) => s + d.importe, 0));
    salida.total_gastos = totalGastos;
    salida.sin_identificar = listaSin.map((x) => {
      const ig = mapaIgnorados[(x.id || "").trim()];
      return {
        ...x,
        estado: ig ? "ignorado" : "sin_asignar",
        ignorado_por: ig ? ig.por : "",
        ignorado_el: ig ? ig.el : "",
        reclamar: `https://pena-estado.vercel.app/?reclamo=${encodeURIComponent(x.id)}`,
      };
    });
    salida.extractos = todosExtractos.filter((e) => e.categoria !== "personal");
    salida.saldo_ancla = saldoAncla;
    salida.descuadres = descuadres;
    salida.devoluciones = listaDevoluciones;
    // Señal para saber si el aviso al grupo está silenciado en este despliegue (pruebas).
    salida.silencio_telegram = process.env.SILENCIO_TELEGRAM === "1";
    salida.total_devoluciones = totalDevoluciones;
    return salida;
  } catch (e) {
    console.error("estado vivo:", e.message);
    return null;
  }
}
