// Reconocer nombres "casi iguales" (coincidencia aproximada) al importar turnos.
//
// En los Excel de operaciones los nombres vienen sin tildes, abreviados o con letras
// cambiadas: "FRILYNG PEREZ" ↔ "Frillyn Pérez", "PEDRO AJCOT" ↔ "Pedro Ortíz Ajcot",
// "BYRON PEREZ" ↔ "Bayron Pérez". Aquí se mide qué tan parecidos son dos nombres:
//
//  1. Se normalizan: sin tildes, minúsculas, solo letras y espacios.
//  2. Se comparan palabra por palabra con la similitud de Jaro-Winkler (0 = nada que ver,
//     1 = idénticas; tolera letras de más, de menos o cambiadas y premia el mismo inicio).
//  3. Cada palabra del nombre más corto se empareja con la palabra más parecida del otro
//     (sin repetir), en cualquier orden. Así "Pedro Ajcot" coincide con "Pedro Ortíz Ajcot".
//     El puntaje es el promedio, con una pequeña resta por cada palabra que sobra.
//
// Para no asignar un turno a la persona equivocada solo se acepta un nombre si:
//  - el puntaje es alto (≥ UMBRAL_ACEPTAR) y TODAS sus palabras se parecen de verdad
//    (≥ UMBRAL_PALABRA): "Walter Soberanis" NO se confunde con "Walter Mejía";
//  - y el segundo candidato queda claramente por debajo (MARGEN_MINIMO). Si hay empate,
//    se prefiere a quien tiene como unidad fija la unidad de esa fila; si aun así no se
//    distingue, no se adivina: se informa como error con las sugerencias.

export const UMBRAL_ACEPTAR = 0.88
export const UMBRAL_PALABRA = 0.8
export const UMBRAL_SUGERIR = 0.72
export const MARGEN_MINIMO = 0.05
const PENALIZACION_PALABRA_EXTRA = 0.015

/** Minúsculas, sin tildes ni signos, espacios simples. "José  Pérez." → "jose perez" */
export function normalizarNombre(texto: unknown): string {
  if (texto === null || texto === undefined) return ''
  return String(texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-zñ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Similitud de Jaro-Winkler entre dos palabras (0 a 1). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1
  if (!a || !b) return 0
  const ventana = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1)
  const usadosA = new Array<boolean>(a.length).fill(false)
  const usadosB = new Array<boolean>(b.length).fill(false)
  let coincidencias = 0
  for (let i = 0; i < a.length; i++) {
    const desde = Math.max(0, i - ventana)
    const hasta = Math.min(b.length - 1, i + ventana)
    for (let j = desde; j <= hasta; j++) {
      if (usadosB[j] || a[i] !== b[j]) continue
      usadosA[i] = true
      usadosB[j] = true
      coincidencias++
      break
    }
  }
  if (coincidencias === 0) return 0
  let transposiciones = 0
  let k = 0
  for (let i = 0; i < a.length; i++) {
    if (!usadosA[i]) continue
    while (!usadosB[k]) k++
    if (a[i] !== b[k]) transposiciones++
    k++
  }
  const m = coincidencias
  const jaro = (m / a.length + m / b.length + (m - transposiciones / 2) / m) / 3
  let prefijo = 0
  while (prefijo < Math.min(4, a.length, b.length) && a[prefijo] === b[prefijo]) prefijo++
  return jaro + prefijo * 0.1 * (1 - jaro)
}

export type Similitud = { puntaje: number; peorPalabra: number }

/** Qué tan parecidos son dos nombres completos (ya normalizados o no). */
export function similitudNombres(x: string, y: string): Similitud {
  const a = normalizarNombre(x).split(' ').filter(Boolean)
  const b = normalizarNombre(y).split(' ').filter(Boolean)
  if (a.length === 0 || b.length === 0) return { puntaje: 0, peorPalabra: 0 }
  const [corto, largo] = a.length <= b.length ? [a, b] : [b, a]

  // Emparejamiento voraz: primero los pares más parecidos, sin repetir palabras
  const pares: { i: number; j: number; s: number }[] = []
  corto.forEach((p, i) => largo.forEach((q, j) => pares.push({ i, j, s: jaroWinkler(p, q) })))
  pares.sort((p, q) => q.s - p.s)
  const usadasCorto = new Set<number>()
  const usadasLargo = new Set<number>()
  const puntajes: number[] = []
  for (const par of pares) {
    if (usadasCorto.has(par.i) || usadasLargo.has(par.j)) continue
    usadasCorto.add(par.i)
    usadasLargo.add(par.j)
    puntajes.push(par.s)
    if (puntajes.length === corto.length) break
  }

  const promedio = puntajes.reduce((t, s) => t + s, 0) / corto.length
  const sobran = largo.length - corto.length
  return {
    puntaje: Math.max(0, promedio - sobran * PENALIZACION_PALABRA_EXTRA),
    peorPalabra: Math.min(...puntajes),
  }
}

export type CandidatoNombre = { id: string; nombre: string; vehiculoId?: string | null }

export type ResultadoBusquedaNombre<T extends CandidatoNombre> =
  | { tipo: 'exacto' | 'aproximado'; candidato: T; puntaje: number }
  | { tipo: 'ninguno'; sugerencias: T[] }

/**
 * Busca a qué persona del catálogo se refiere un nombre escrito a mano.
 * `vehiculoId` (opcional) es la unidad de la fila: sirve para desempatar.
 */
export function buscarNombre<T extends CandidatoNombre>(escrito: string, candidatos: T[], vehiculoId?: string | null): ResultadoBusquedaNombre<T> {
  const buscado = normalizarNombre(escrito)
  if (!buscado) return { tipo: 'ninguno', sugerencias: [] }

  const exactos = candidatos.filter((c) => normalizarNombre(c.nombre) === buscado)
  if (exactos.length === 1) return { tipo: 'exacto', candidato: exactos[0], puntaje: 1 }
  if (exactos.length > 1) {
    // Dos personas con el mismo nombre: solo se decide si la unidad de la fila lo aclara
    const deLaUnidad = vehiculoId ? exactos.filter((c) => c.vehiculoId === vehiculoId) : []
    if (deLaUnidad.length === 1) return { tipo: 'exacto', candidato: deLaUnidad[0], puntaje: 1 }
    return { tipo: 'ninguno', sugerencias: exactos }
  }

  // Una sola palabra ("SUPLENTE", "Pedro") no identifica a nadie con seguridad: no se adivina
  if (!buscado.includes(' ')) return { tipo: 'ninguno', sugerencias: [] }

  const evaluados = candidatos
    .map((c) => ({ c, ...similitudNombres(buscado, c.nombre) }))
    .filter((e) => e.puntaje >= UMBRAL_SUGERIR)
    .sort((p, q) => q.puntaje - p.puntaje)
  const sugerencias = evaluados.slice(0, 3).map((e) => e.c)

  const validos = evaluados.filter((e) => e.puntaje >= UMBRAL_ACEPTAR && e.peorPalabra >= UMBRAL_PALABRA)
  if (validos.length === 0) return { tipo: 'ninguno', sugerencias }

  const [mejor, segundo] = validos
  if (!segundo || mejor.puntaje - segundo.puntaje >= MARGEN_MINIMO) {
    return { tipo: 'aproximado', candidato: mejor.c, puntaje: mejor.puntaje }
  }
  // Empate: decide la unidad de la fila, si solo uno de los empatados es de esa unidad
  const empatados = validos.filter((e) => mejor.puntaje - e.puntaje < MARGEN_MINIMO)
  const deLaUnidad = vehiculoId ? empatados.filter((e) => e.c.vehiculoId === vehiculoId) : []
  if (deLaUnidad.length === 1) return { tipo: 'aproximado', candidato: deLaUnidad[0].c, puntaje: deLaUnidad[0].puntaje }
  return { tipo: 'ninguno', sugerencias: empatados.map((e) => e.c) }
}
