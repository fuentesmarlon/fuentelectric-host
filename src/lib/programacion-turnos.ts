// Programación por unidad: la cuadrícula tipo Excel (personas × días) agrupada por vehículo.
// Aquí está la parte que no depende de React ni de la base de datos:
//  - cálculo del periodo (semana actual o rango elegido) que se muestra,
//  - planificación y validación de los cambios antes de guardarlos.
// Las reglas de negocio NO se duplican: se usan las de lib/reglas-turno.ts, igual que
// crear/editar asistencia y la carga masiva.

import { HORARIOS_DIURNOS, HORARIOS_NOCTURNOS, RANGO_HORARIO, esHorarioValidoParaTipoTurno } from '@/lib/horarios-turno'
import { validarCatalogosTurno, validarConflictosDelDia, type TurnoDelDia } from '@/lib/reglas-turno'

// ── Periodo visible ─────────────────────────────────────────────────────────

/** Días que se muestran como máximo a la vez (la cuadrícula sigue siendo manejable). */
export const MAX_DIAS_PROGRAMACION = 31

export type PeriodoProgramacion = {
  /** Identifica el periodo (desde_hasta): al cambiarlo se reinicia la cuadrícula. */
  clave: string
  desde: string
  hasta: string
  titulo: string
  /** Mismo número de días, justo antes y justo después. */
  anterior: { desde: string; hasta: string }
  siguiente: { desde: string; hasta: string }
  /** Atajos calculados a partir de hoy. */
  atajos: { semana: { desde: string; hasta: string }; quincena: { desde: string; hasta: string }; mes: { desde: string; hasta: string } }
  /** Aviso si el rango pedido no era válido o era demasiado largo y se ajustó. */
  aviso: string | null
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const DIA_MS = 86_400_000

const dosDigitos = (n: number) => String(n).padStart(2, '0')
const aTiempo = (iso: string) => Date.parse(`${iso}T12:00:00Z`)
const aIso = (t: number) => new Date(t).toISOString().slice(0, 10)
/** Suma días a una fecha YYYY-MM-DD. */
export const sumarDias = (iso: string, dias: number) => aIso(aTiempo(iso) + dias * DIA_MS)
const esFechaValida = (v: string | undefined): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(aTiempo(v)) && aIso(aTiempo(v)) === v &&
  v >= '2000-01-01' && v <= '2100-12-31'

/** Lunes a domingo de la semana de `iso`. */
export function semanaDe(iso: string) {
  const diaSemana = new Date(aTiempo(iso)).getUTCDay() // 0 = domingo
  const desde = sumarDias(iso, -((diaSemana + 6) % 7))
  return { desde, hasta: sumarDias(desde, 6) }
}

function quincenaDe(iso: string) {
  const base = iso.slice(0, 7)
  const ultimo = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate()
  return Number(iso.slice(8)) <= 15
    ? { desde: `${base}-01`, hasta: `${base}-15` }
    : { desde: `${base}-16`, hasta: `${base}-${dosDigitos(ultimo)}` }
}

function mesDe(iso: string) {
  const base = iso.slice(0, 7)
  const ultimo = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate()
  return { desde: `${base}-01`, hasta: `${base}-${dosDigitos(ultimo)}` }
}

function tituloDe(desde: string, hasta: string): string {
  const d = { dia: Number(desde.slice(8)), mes: MESES[Number(desde.slice(5, 7)) - 1], anio: desde.slice(0, 4) }
  const h = { dia: Number(hasta.slice(8)), mes: MESES[Number(hasta.slice(5, 7)) - 1], anio: hasta.slice(0, 4) }
  if (desde === hasta) return `${d.dia} de ${d.mes} de ${d.anio}`
  if (d.anio !== h.anio) return `Del ${d.dia} de ${d.mes} de ${d.anio} al ${h.dia} de ${h.mes} de ${h.anio}`
  if (d.mes !== h.mes) return `Del ${d.dia} de ${d.mes} al ${h.dia} de ${h.mes} de ${h.anio}`
  return `Del ${d.dia} al ${h.dia} de ${h.mes} de ${h.anio}`
}

/**
 * Lee ?desde=&hasta= (YYYY-MM-DD). Por defecto muestra la semana de hoy (lunes a domingo).
 * Si solo viene `desde`, muestra 7 días; si el rango pasa de MAX_DIAS_PROGRAMACION, se recorta.
 */
export function calcularPeriodoProgramacion(params: { desde?: string; hasta?: string }, hoyIso: string): PeriodoProgramacion {
  let { desde, hasta } = semanaDe(hoyIso)
  let aviso: string | null = null

  const pedidoDesde = params.desde
  const pedidoHasta = params.hasta
  if (pedidoDesde !== undefined || pedidoHasta !== undefined) {
    if (!esFechaValida(pedidoDesde) || (pedidoHasta !== undefined && !esFechaValida(pedidoHasta))) {
      aviso = 'Las fechas elegidas no son válidas; se muestra la semana actual.'
    } else {
      desde = pedidoDesde
      hasta = esFechaValida(pedidoHasta) ? pedidoHasta : sumarDias(pedidoDesde, 6)
      if (hasta < desde) [desde, hasta] = [hasta, desde]
      const maximo = sumarDias(desde, MAX_DIAS_PROGRAMACION - 1)
      if (hasta > maximo) {
        hasta = maximo
        aviso = `Se muestran como máximo ${MAX_DIAS_PROGRAMACION} días a la vez: del ${desde.split('-').reverse().join('/')} al ${hasta.split('-').reverse().join('/')}.`
      }
    }
  }

  const largo = Math.round((aTiempo(hasta) - aTiempo(desde)) / DIA_MS) + 1
  return {
    clave: `${desde}_${hasta}`,
    desde,
    hasta,
    titulo: tituloDe(desde, hasta),
    anterior: { desde: sumarDias(desde, -largo), hasta: sumarDias(desde, -1) },
    siguiente: { desde: sumarDias(hasta, 1), hasta: sumarDias(hasta, largo) },
    atajos: { semana: semanaDe(hoyIso), quincena: quincenaDe(hoyIso), mes: mesDe(hoyIso) },
    aviso,
  }
}

/** Todos los días entre dos fechas YYYY-MM-DD (incluidas). */
export function diasDelRango(desde: string, hasta: string): string[] {
  const dias: string[] = []
  for (let t = aTiempo(desde); t <= aTiempo(hasta); t += DIA_MS) dias.push(aIso(t))
  return dias
}

/** Clave de una celda de la cuadrícula: unidad | trabajador | día. */
export const claveCelda = (vehiculoId: string, asignadoId: string, fecha: string) => `${vehiculoId}|${asignadoId}|${fecha}`

/** Jornada (DIURNO/NOCTURNO) que corresponde a un horario. */
export const jornadaDeHorario = (horario: string) => RANGO_HORARIO[horario]?.tipo ?? null

/**
 * Horario que se propone para un turno extra marcado en la cuadrícula.
 * Si la persona ya trabaja otra jornada ese día, es la jornada contraria con el horario
 * más pegado al otro turno que no se traslape (06–18 → 18–06, 19–07 → 07–19...).
 * Si ese día no tiene otro turno (extra en su día de descanso), es el horario de su fila.
 */
export function horarioExtraAutomatico(otroHorario: string | null, horarioFila: string): string {
  const otro = otroHorario ? RANGO_HORARIO[otroHorario] : undefined
  if (!otro) return horarioFila
  if (otro.tipo === 'DIURNO') {
    return HORARIOS_NOCTURNOS.find((h) => RANGO_HORARIO[h].inicio >= otro.fin) ?? horarioFila
  }
  return [...HORARIOS_DIURNOS].reverse().find((h) => RANGO_HORARIO[h].fin <= otro.inicio) ?? horarioFila
}

// ── Validación de los cambios ───────────────────────────────────────────────

export const MAX_CAMBIOS_PROGRAMACION = 5000

export type TurnoNuevoProgramacion = {
  asignadoId: string
  vehiculoId: string
  fecha: string
  horario: string
  areaId: string
  /** Turno extra (doble jornada o día de descanso trabajado). */
  esTurnoExtra: boolean
}

export type TurnoExistenteProgramacion = TurnoDelDia & {
  id: string
  fecha: string
  asignadoNombre: string | null
  areaNombre: string | null
  vehiculoCodigo: string | null
  comentario: string | null
}

type CatalogoTrabajador = { id: string; nombre: string; disponibilidad: string | null; puesto?: string | null }
type CatalogoVehiculo = { id: string; codigo: string; estado?: string | null; noPersonas: number }
type CatalogoArea = { id: string; nombre: string; estado?: string | null }

export type ErrorProgramacion = { clave: string; motivo: string }

export type TurnoAPlanificar = TurnoNuevoProgramacion & {
  tipoTurno: 'DIURNO' | 'NOCTURNO'
  esCupoExtra: boolean
  asignadoNombre: string
  vehiculoCodigo: string
  areaNombre: string
}

export type PlanProgramacion = {
  errores: ErrorProgramacion[]
  crear: TurnoAPlanificar[]
  eliminar: TurnoExistenteProgramacion[]
  /** Turnos que se pidió eliminar pero ya no existían (otra persona los borró antes). */
  yaEliminados: number
}

/**
 * Decide qué se crea y qué se elimina, y valida TODO antes de tocar la base de datos.
 * `existentes` son los turnos de esas fechas de las personas y unidades involucradas
 * (incluidos los que se van a eliminar). Si hay un solo error, no se debe guardar nada.
 *
 * Orden: primero se quitan los turnos a eliminar (así un descanso libera el cupo) y
 * después se valida cada turno nuevo contra lo que ya hay y contra los nuevos anteriores.
 * Turno extra: se valida igual que en el formulario individual (doble jornada solo si uno
 * de los dos es extra y los horarios no se traslapan).
 * Cupo lleno: si `permitirCupoExtra`, el turno se guarda marcado como "cupo extra"
 * (igual que la casilla del formulario individual); si no, es un error.
 */
export function planificarProgramacion(datos: {
  crear: TurnoNuevoProgramacion[]
  eliminarIds: string[]
  existentes: TurnoExistenteProgramacion[]
  trabajadores: Map<string, CatalogoTrabajador>
  vehiculos: Map<string, CatalogoVehiculo>
  areas: Map<string, CatalogoArea>
  permitirCupoExtra: boolean
  hoyIso: string
}): PlanProgramacion {
  const errores: ErrorProgramacion[] = []
  const porId = new Map(datos.existentes.map((t) => [t.id, t]))

  // 1. Eliminaciones
  const eliminar: TurnoExistenteProgramacion[] = []
  let yaEliminados = 0
  for (const id of new Set(datos.eliminarIds)) {
    const turno = porId.get(id)
    if (!turno) {
      yaEliminados++
      continue
    }
    if (turno.fecha < datos.hoyIso) {
      errores.push({
        clave: claveCelda(turno.vehiculoId ?? '', turno.asignadoId ?? '', turno.fecha),
        motivo: `No se puede eliminar el turno del ${turno.fecha} de ${turno.asignadoNombre ?? 'este trabajador'} porque la fecha ya pasó.`,
      })
      continue
    }
    eliminar.push(turno)
  }
  const idsEliminados = new Set(eliminar.map((t) => t.id))

  // Turnos que quedan por día, para validar los nuevos contra ellos
  const porDia = new Map<string, TurnoDelDia[]>()
  for (const t of datos.existentes) {
    if (idsEliminados.has(t.id)) continue
    const lista = porDia.get(t.fecha) ?? []
    lista.push(t)
    porDia.set(t.fecha, lista)
  }

  // 2. Turnos nuevos, en orden estable (fecha, unidad, persona) para que los mensajes no cambien
  const crear: TurnoAPlanificar[] = []
  const vistos = new Set<string>()
  const ordenados = [...datos.crear].sort((a, b) =>
    a.fecha.localeCompare(b.fecha) || a.vehiculoId.localeCompare(b.vehiculoId) || a.asignadoId.localeCompare(b.asignadoId) || Number(a.esTurnoExtra) - Number(b.esTurnoExtra),
  )

  for (const nuevo of ordenados) {
    const clave = claveCelda(nuevo.vehiculoId, nuevo.asignadoId, nuevo.fecha)
    const trabajador = datos.trabajadores.get(nuevo.asignadoId)
    const vehiculo = datos.vehiculos.get(nuevo.vehiculoId)
    const area = datos.areas.get(nuevo.areaId)
    const tipoTurno = jornadaDeHorario(nuevo.horario)

    if (!trabajador || !vehiculo || !area) {
      errores.push({ clave, motivo: 'El trabajador, la unidad o el área ya no existen. Actualiza la página.' })
      continue
    }
    if (!tipoTurno || !esHorarioValidoParaTipoTurno(tipoTurno, nuevo.horario)) {
      errores.push({ clave, motivo: `El horario elegido para ${trabajador.nombre} no es válido.` })
      continue
    }
    if (nuevo.fecha < datos.hoyIso) {
      errores.push({ clave, motivo: `No se puede programar a ${trabajador.nombre} el ${nuevo.fecha} porque la fecha ya pasó.` })
      continue
    }
    const llave = `${nuevo.asignadoId}|${nuevo.fecha}|${tipoTurno}`
    if (vistos.has(llave)) {
      errores.push({ clave, motivo: `${trabajador.nombre} está marcado dos veces el ${nuevo.fecha} en la jornada ${tipoTurno === 'DIURNO' ? 'diurna' : 'nocturna'} (revisa si aparece en dos unidades o si el turno extra cae en la misma jornada que su turno normal).` })
      continue
    }

    const motivoCatalogo = validarCatalogosTurno({ trabajador, vehiculo, area })
    if (motivoCatalogo) {
      errores.push({ clave, motivo: motivoCatalogo })
      continue
    }

    const propuesto = {
      asignadoId: nuevo.asignadoId,
      nombreTrabajador: trabajador.nombre,
      vehiculoId: nuevo.vehiculoId,
      codigoVehiculo: vehiculo.codigo,
      cupoVehiculo: vehiculo.noPersonas,
      tipoTurno,
      horario: nuevo.horario,
      esTurnoExtra: nuevo.esTurnoExtra,
      esCupoExtra: false,
    }
    const delDia = porDia.get(nuevo.fecha) ?? []
    let conflicto = validarConflictosDelDia(propuesto, delDia)
    let esCupoExtra = false
    if (conflicto && datos.permitirCupoExtra && !validarConflictosDelDia({ ...propuesto, esCupoExtra: true }, delDia)) {
      // El único problema era el cupo y se autorizó el cupo extra
      conflicto = null
      esCupoExtra = true
    }
    if (conflicto) {
      errores.push({ clave, motivo: `${conflicto} (fecha ${nuevo.fecha})` })
      continue
    }

    vistos.add(llave)
    delDia.push({ asignadoId: nuevo.asignadoId, vehiculoId: nuevo.vehiculoId, tipoTurno, horario: nuevo.horario, esTurnoExtra: nuevo.esTurnoExtra })
    porDia.set(nuevo.fecha, delDia)
    crear.push({
      ...nuevo,
      tipoTurno,
      esCupoExtra,
      asignadoNombre: trabajador.nombre,
      vehiculoCodigo: vehiculo.codigo,
      areaNombre: area.nombre,
    })
  }

  return { errores, crear, eliminar, yaEliminados }
}

/** Patrón de rotación: N días trabaja, M descansa, empezando en `inicio` (índice del día). */
export function diaTrabajaEnPatron(indiceDia: number, inicio: number, diasTrabajo: number, diasDescanso: number): boolean {
  if (indiceDia < inicio) return false
  const ciclo = diasTrabajo + diasDescanso
  return (indiceDia - inicio) % ciclo < diasTrabajo
}
