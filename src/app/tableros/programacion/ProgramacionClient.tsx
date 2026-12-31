'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type MouseEvent, type PointerEvent } from 'react'
import { useDashboardFeedback } from '@/components/dashboard/feedback'
import { PageHeading } from '@/components/dashboard/presentation'
import { SelectorPeriodo } from '@/components/dashboard/selector-periodo'
import { TrabajadorCombobox } from '../asistencias/TrabajadorCombobox'
import { guardarProgramacion } from './actions'
import {
  claveCelda,
  diaTrabajaEnPatron,
  horarioExtraAutomatico,
  jornadaDeHorario,
  type ErrorProgramacion,
  type TurnoNuevoProgramacion,
  type PeriodoProgramacion,
} from '@/lib/programacion-turnos'
import { HORARIO_CORTO, HORARIOS_DIURNOS, HORARIOS_NOCTURNOS, obtenerEtiquetaHorario } from '@/lib/horarios-turno'
import { formatearIsoCorto } from '@/lib/form-validation'
import { formatearDuracion } from '@/lib/horas-extra'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/dashboard/ui'
import {
  AlertTriangle,
  CalendarRange,
  Clock,
  LoaderCircle,
  Repeat,
  Save,
  Search,
  Undo2,
  UserPlus,
  X,
  Zap,
} from 'lucide-react'

// ── Tipos que llegan desde page.tsx ─────────────────────────────────────────

export type TurnoCelda = {
  id: string
  asignadoId: string
  asignadoNombre: string
  vehiculoId: string
  vehiculoCodigo: string
  fecha: string
  tipoTurno: string
  horario: string
  areaNombre: string
  esTurnoExtra: boolean
  esCupoExtra: boolean
}

type TrabajadorOpcion = { id: string; nombre: string; puesto: string | null; horarioEstablecido: string }

export type GrupoUnidad = {
  vehiculoId: string
  codigo: string
  tipo: string
  noPersonas: number
  disponible: boolean
  estadoLabel: string
  areaSugeridaId: string | null
  fijos: TrabajadorOpcion[]
}

type Fila = {
  trabajadorId: string
  nombre: string
  puesto: string | null
  horarioBase: string
  /** fijo: su unidad fija es esta; turnos: ya tiene turnos aquí en el periodo; agregado: añadido a mano. */
  origen: 'fijo' | 'turnos' | 'agregado'
  /** false si ya no está activo (solo se pueden quitar sus turnos, no crear nuevos). */
  activo: boolean
}

type Marca = 'crear' | 'eliminar'
/** Turno extra marcado: `horario` es un horario concreto o HORARIO_AUTO (se calcula al guardar). */
type MarcaExtra = { tipo: 'crear'; horario: string } | { tipo: 'eliminar' }
/**
 * Cada celda tiene dos capas: el turno normal (12) y el turno extra (E).
 * `horario` guarda los cambios de hora de turnos ya guardados: id del turno → horario nuevo.
 */
type Marcas = { normal: Map<string, Marca>; extra: Map<string, MarcaExtra>; horario: Map<string, string> }
type Capa = 'normal' | 'extra'
/** Qué hace el clic: marcar turnos normales, marcar turnos extra o cambiar la hora de uno guardado. */
type Modo = Capa | 'horario'
type EstadoCapa = 'guardado' | 'nuevo' | 'eliminar' | 'vacio'
type EstadoCelda = 'guardado' | 'nuevo' | 'eliminar' | 'descanso' | 'otra'

const HORARIO_AUTO = 'AUTO'
const sinMarcas = (): Marcas => ({ normal: new Map(), extra: new Map(), horario: new Map() })
const trabaja = (estado: EstadoCapa) => estado === 'guardado' || estado === 'nuevo'
const estadoCapa = (guardados: number, marca: 'crear' | 'eliminar' | undefined): EstadoCapa =>
  guardados > 0 ? (marca === 'eliminar' ? 'eliminar' : 'guardado') : marca === 'crear' ? 'nuevo' : 'vacio'

/** Horario en el espacio de una celda: NOCTURNO_21_09 → «21-09». */
const horaCelda = (horario: string) => (HORARIO_CORTO[horario] ?? horario).replace('h', '')

const DIAS_SEMANA = ['DO', 'LU', 'MA', 'MI', 'JU', 'VI', 'SA']
const NOMBRES_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const diaSemana = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay()
const claveFila = (vehiculoId: string, trabajadorId: string) => `${vehiculoId}|${trabajadorId}`

function normalizar(texto: string) {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

const CLASES_CELDA: Record<EstadoCelda, string> = {
  guardado: 'bg-[#DDF3DE] text-[#1E6B23] border-[#B5DFB8] dark:bg-[#1A3A22] dark:text-[#A3E0AA] dark:border-[#2F6239]',
  nuevo: 'bg-[#C4ECC6] text-[#1E6B23] border-2 border-dashed border-[#2E7D32] dark:bg-[#22502C] dark:text-[#C2F0C7] dark:border-[#7CCB83]',
  eliminar: 'bg-[#FDEEEF] text-[#C62828] border-2 border-dashed border-[#C62828] line-through dark:bg-[#3A1D20] dark:text-[#F59C9C] dark:border-[#E57373]',
  descanso: 'bg-[#ECEFFB] text-[#4453A6] border-[#D5DBF3] dark:bg-[#1D2740] dark:text-[#9EACE0] dark:border-[#2E3B5E]',
  otra: 'bg-muted text-muted-foreground border-border text-[9px] leading-tight',
}

/** Turno guardado con hora nueva, sin guardar todavía. */
const CLASE_HORA_CAMBIADA = 'bg-[#DCEBFA] text-[#0B4F8A] border-2 border-dashed border-[#0B4F8A] dark:bg-[#17385A] dark:text-[#B5D9FA] dark:border-[#7DB8EE]'

/** Celda que solo tiene turno extra (sin turno normal en esa unidad). */
const CLASES_EXTRA: Record<Exclude<EstadoCapa, 'vacio'>, string> = {
  guardado: 'bg-[#EDE7F6] text-[#5E35B1] border-[#D1C4E9] dark:bg-[#2E2348] dark:text-[#CBB8F2] dark:border-[#4C3B75]',
  nuevo: 'bg-[#DCD0F2] text-[#5E35B1] border-2 border-dashed border-[#5E35B1] dark:bg-[#3D2E61] dark:text-[#DDD0FA] dark:border-[#B39DDB]',
  eliminar: CLASES_CELDA.eliminar,
}

/** Insignia «E» cuando la celda tiene turno normal y además turno extra (doble jornada). */
const CLASES_INSIGNIA_EXTRA: Record<Exclude<EstadoCapa, 'vacio'>, string> = {
  guardado: 'bg-[#5E35B1] text-white',
  nuevo: 'bg-card text-[#5E35B1] border border-dashed border-[#5E35B1] dark:text-[#CBB8F2] dark:border-[#B39DDB]',
  eliminar: 'bg-[#C62828] text-white line-through',
}

export default function ProgramacionClient({
  periodo,
  dias,
  hoyIso,
  grupos,
  turnos,
  areas,
  trabajadores,
  sinUnidadFija,
  horasExtra,
}: {
  periodo: PeriodoProgramacion
  dias: string[]
  hoyIso: string
  grupos: GrupoUnidad[]
  turnos: TurnoCelda[]
  areas: { id: string; nombre: string }[]
  trabajadores: TrabajadorOpcion[]
  sinUnidadFija: number
  /** Minutos de horas extra sueltas por "trabajadorId|fecha" (se muestran como +2h en la celda). */
  horasExtra: Record<string, number>
}) {
  const { notify } = useDashboardFeedback()
  const [marcas, setMarcas] = useState<Marcas>(sinMarcas)
  const [modo, setModo] = useState<Modo>('normal')
  const [horarioExtraElegido, setHorarioExtraElegido] = useState(HORARIO_AUTO)
  const [horarioFila, setHorarioFila] = useState<Record<string, string>>({})
  const [areaGrupo, setAreaGrupo] = useState<Record<string, string>>({})
  const [agregados, setAgregados] = useState<Record<string, string[]>>({})
  const [errores, setErrores] = useState<Map<string, string>>(() => new Map())
  const [mensajeError, setMensajeError] = useState<string | null>(null)
  const [busqueda, setBusqueda] = useState('')
  const [confirmar, setConfirmar] = useState(false)
  const [permitirCupoExtra, setPermitirCupoExtra] = useState(false)
  const [patronPara, setPatronPara] = useState<{ grupo: GrupoUnidad; fila: Fila } | null>(null)
  const [agregarEn, setAgregarEn] = useState<GrupoUnidad | null>(null)
  const [cambiarHoraEn, setCambiarHoraEn] = useState<{ grupo: GrupoUnidad; fila: Fila; dia: string } | null>(null)
  const [isPending, startTransition] = useTransition()

  // ── Ancho de la cuadrícula ──
  // La tabla ocupa todo el ancho y los días se reparten el espacio. Si no cabe (periodos
  // largos), se desplaza de lado con una barra arriba que acompaña al bajar la página.
  // Para bajar se usa siempre el scroll general de la página, no uno propio de la tabla.
  const contenedorRef = useRef<HTMLDivElement>(null)
  const tablaRef = useRef<HTMLTableElement>(null)
  const barraRef = useRef<HTMLDivElement>(null)
  const [anchoTabla, setAnchoTabla] = useState(0)
  const [desborda, setDesborda] = useState(false)
  useEffect(() => {
    const contenedor = contenedorRef.current
    const tabla = tablaRef.current
    if (!contenedor || !tabla) return
    const observador = new ResizeObserver(() => {
      setAnchoTabla(tabla.offsetWidth)
      setDesborda(tabla.offsetWidth > contenedor.clientWidth + 1)
    })
    observador.observe(contenedor)
    observador.observe(tabla)
    return () => observador.disconnect()
  }, [])
  const moverDesde = (origen: HTMLDivElement | null, destino: HTMLDivElement | null) => {
    if (origen && destino && destino.scrollLeft !== origen.scrollLeft) destino.scrollLeft = origen.scrollLeft
  }

  // ── Índices de los turnos guardados ──
  const { turnosPorCelda, turnosPorPersonaDia } = useMemo(() => {
    const porCelda = new Map<string, TurnoCelda[]>()
    const porPersonaDia = new Map<string, TurnoCelda[]>()
    for (const t of turnos) {
      const c = claveCelda(t.vehiculoId, t.asignadoId, t.fecha)
      porCelda.set(c, [...(porCelda.get(c) ?? []), t])
      const p = `${t.asignadoId}|${t.fecha}`
      porPersonaDia.set(p, [...(porPersonaDia.get(p) ?? []), t])
    }
    return { turnosPorCelda: porCelda, turnosPorPersonaDia: porPersonaDia }
  }, [turnos])

  const trabajadoresPorId = useMemo(() => new Map(trabajadores.map((t) => [t.id, t])), [trabajadores])

  // ── Filas de cada unidad: personal fijo + quien ya tiene turnos ahí + agregados a mano ──
  const filasPorGrupo = useMemo(() => {
    const resultado = new Map<string, Fila[]>()
    for (const g of grupos) {
      const filas: Fila[] = g.fijos.map((t) => ({
        trabajadorId: t.id, nombre: t.nombre, puesto: t.puesto, horarioBase: t.horarioEstablecido, origen: 'fijo', activo: true,
      }))
      const ya = new Set(filas.map((f) => f.trabajadorId))
      for (const t of turnos) {
        if (t.vehiculoId !== g.vehiculoId || ya.has(t.asignadoId)) continue
        ya.add(t.asignadoId)
        const activo = trabajadoresPorId.get(t.asignadoId)
        filas.push({
          trabajadorId: t.asignadoId,
          nombre: activo?.nombre ?? t.asignadoNombre,
          puesto: activo?.puesto ?? null,
          horarioBase: activo?.horarioEstablecido ?? t.horario,
          origen: 'turnos',
          activo: Boolean(activo),
        })
      }
      for (const id of agregados[g.vehiculoId] ?? []) {
        const t = trabajadoresPorId.get(id)
        if (!t || ya.has(id)) continue
        ya.add(id)
        filas.push({ trabajadorId: id, nombre: t.nombre, puesto: t.puesto, horarioBase: t.horarioEstablecido, origen: 'agregado', activo: true })
      }
      resultado.set(g.vehiculoId, filas)
    }
    return resultado
  }, [grupos, turnos, agregados, trabajadoresPorId])

  const horarioDe = useCallback(
    (vehiculoId: string, fila: Fila) => horarioFila[claveFila(vehiculoId, fila.trabajadorId)] ?? fila.horarioBase,
    [horarioFila],
  )

  /** ¿El turno guardado está marcado para quitarse? */
  const seQuita = useCallback(
    (t: TurnoCelda) => {
      const c = claveCelda(t.vehiculoId, t.asignadoId, t.fecha)
      return t.esTurnoExtra ? marcas.extra.get(c)?.tipo === 'eliminar' : marcas.normal.get(c) === 'eliminar'
    },
    [marcas],
  )

  // Cambios de hora que siguen vigentes (si el turno además se quita, manda quitarlo)
  const cambiosHora = useMemo(
    () => turnos.flatMap((turno) => {
      const horario = marcas.horario.get(turno.id)
      return horario && horario !== turno.horario && !seQuita(turno) ? [{ turno, horario }] : []
    }),
    [turnos, marcas, seQuita],
  )
  const horaNueva = useMemo(() => new Map(cambiosHora.map((c) => [c.turno.id, c.horario])), [cambiosHora])
  /** Hora con la que quedará el turno: la nueva si se cambió, o la guardada. */
  const horaDe = useCallback((t: TurnoCelda) => horaNueva.get(t.id) ?? t.horario, [horaNueva])

  // ── Estado de una celda (capa normal y capa extra) ──
  const infoCelda = useCallback(
    (g: GrupoUnidad, fila: Fila, dia: string) => {
      const clave = claveCelda(g.vehiculoId, fila.trabajadorId, dia)
      const enCelda = turnosPorCelda.get(clave) ?? []
      const normales = enCelda.filter((t) => !t.esTurnoExtra)
      const extras = enCelda.filter((t) => t.esTurnoExtra)
      const marcaExtra = marcas.extra.get(clave)
      const normal = estadoCapa(normales.length, marcas.normal.get(clave))
      const extra = estadoCapa(extras.length, marcaExtra?.tipo)
      // Turnos de la persona ese día en otras unidades (sin contar los que se van a quitar)
      const otras = (turnosPorPersonaDia.get(`${fila.trabajadorId}|${dia}`) ?? []).filter((t) => t.vehiculoId !== g.vehiculoId && !seQuita(t))
      const pasado = dia < hoyIso
      const puedeCrear = !pasado && g.disponible && fila.activo
      return {
        clave, normal, extra, normales, extras, marcaExtra, otras,
        // Turnos guardados a los que se les puede cambiar la hora
        conHoraEditable: !pasado && g.disponible && fila.activo ? enCelda.filter((t) => !seQuita(t)) : [],
        // Un turno normal no puede convivir con otro turno normal en otra unidad (ni misma ni otra jornada)
        editableNormal: !pasado && (normal !== 'vacio' || (puedeCrear && !otras.some((t) => !t.esTurnoExtra))),
        // El turno extra sí: es justo la doble jornada, en esta unidad o en otra
        editableExtra: !pasado && (extra !== 'vacio' || puedeCrear),
      }
    },
    [turnosPorCelda, turnosPorPersonaDia, marcas, hoyIso, seQuita],
  )

  /** Pone la capa indicada de una celda en "trabaja" (true) o "no trabaja" (false). */
  const fijarCelda = useCallback(
    (siguiente: Marcas, g: GrupoUnidad, fila: Fila, dia: string, trabajaDia: boolean, capa: Capa) => {
      const info = infoCelda(g, fila, dia)
      const { clave } = info
      if (capa === 'normal') {
        if (!info.editableNormal) return
        if (info.normales.length > 0) {
          if (trabajaDia) siguiente.normal.delete(clave)
          else siguiente.normal.set(clave, 'eliminar')
        } else if (trabajaDia) siguiente.normal.set(clave, 'crear')
        else siguiente.normal.delete(clave)
        return
      }
      if (!info.editableExtra) return
      if (info.extras.length > 0) {
        if (trabajaDia) siguiente.extra.delete(clave)
        else siguiente.extra.set(clave, { tipo: 'eliminar' })
      } else if (trabajaDia) {
        if (siguiente.extra.get(clave)?.tipo !== 'crear') siguiente.extra.set(clave, { tipo: 'crear', horario: horarioExtraElegido })
      } else siguiente.extra.delete(clave)
    },
    [infoCelda, horarioExtraElegido],
  )

  const aplicar = useCallback(
    (cambios: (siguiente: Marcas) => void) => {
      setMarcas((previas) => {
        const siguiente = { normal: new Map(previas.normal), extra: new Map(previas.extra), horario: new Map(previas.horario) }
        cambios(siguiente)
        return siguiente
      })
      setMensajeError(null)
    },
    [],
  )

  // ── Clic y arrastre (como pintar en Excel) ──
  // Con el ratón: al presionar se decide si se pinta "trabaja" o "descansa" según la primera
  // celda, y al pasar por encima de otras con el botón presionado se les aplica lo mismo.
  // Con teclado (Enter/Espacio) o pantalla táctil, cada toque alterna una celda.
  const pintando = useRef<boolean | null>(null)
  const ignorarClic = useRef(false)
  useEffect(() => {
    const soltar = () => {
      pintando.current = null
      // Si se soltó sobre otra celda no llega ningún clic: se limpia después del posible clic.
      setTimeout(() => { ignorarClic.current = false }, 0)
    }
    window.addEventListener('pointerup', soltar)
    window.addEventListener('pointercancel', soltar)
    return () => {
      window.removeEventListener('pointerup', soltar)
      window.removeEventListener('pointercancel', soltar)
    }
  }, [])

  /** Estado y si se puede cambiar la capa que se está marcando (según el modo). */
  const capaActiva = (g: GrupoUnidad, fila: Fila, dia: string) => {
    const info = infoCelda(g, fila, dia)
    return modo === 'extra'
      ? { estado: info.extra, editable: info.editableExtra }
      : { estado: info.normal, editable: info.editableNormal }
  }

  const abrirCambioHora = (g: GrupoUnidad, fila: Fila, dia: string) => {
    if (infoCelda(g, fila, dia).conHoraEditable.length > 0) setCambiarHoraEn({ grupo: g, fila, dia })
  }
  /** Clic derecho sobre un turno guardado: cambiar su hora sin salir del modo actual. */
  const alClicDerecho = (e: MouseEvent, g: GrupoUnidad, fila: Fila, dia: string) => {
    if (infoCelda(g, fila, dia).conHoraEditable.length === 0) return
    e.preventDefault()
    abrirCambioHora(g, fila, dia)
  }

  const alPresionar = (e: PointerEvent, g: GrupoUnidad, fila: Fila, dia: string) => {
    if (modo === 'horario' || e.pointerType !== 'mouse' || e.button !== 0) return
    const { estado, editable } = capaActiva(g, fila, dia)
    ignorarClic.current = true
    if (!editable) return
    e.preventDefault()
    const objetivo = !trabaja(estado)
    pintando.current = objetivo
    aplicar((s) => fijarCelda(s, g, fila, dia, objetivo, modo))
  }
  const alEntrar = (g: GrupoUnidad, fila: Fila, dia: string) => {
    const objetivo = pintando.current
    if (objetivo === null || modo === 'horario') return
    aplicar((s) => fijarCelda(s, g, fila, dia, objetivo, modo))
  }
  const alClic = (e: MouseEvent, g: GrupoUnidad, fila: Fila, dia: string) => {
    e.preventDefault()
    if (modo === 'horario') {
      abrirCambioHora(g, fila, dia)
      return
    }
    // El ratón ya actuó en pointerdown; este clic es el mismo gesto.
    if (ignorarClic.current) {
      ignorarClic.current = false
      return
    }
    const { estado, editable } = capaActiva(g, fila, dia)
    if (!editable) return
    aplicar((s) => fijarCelda(s, g, fila, dia, !trabaja(estado), modo))
  }

  // ── Horario de los turnos nuevos ──
  // Turno normal nuevo de cada persona por día (en cualquier unidad), para proponer el extra
  const nuevosNormales = useMemo(() => {
    const mapa = new Map<string, string>()
    for (const [clave, marca] of marcas.normal) {
      if (marca !== 'crear') continue
      const [vehiculoId, trabajadorId, dia] = clave.split('|')
      const fila = filasPorGrupo.get(vehiculoId)?.find((f) => f.trabajadorId === trabajadorId)
      if (fila) mapa.set(`${trabajadorId}|${dia}`, horarioDe(vehiculoId, fila))
    }
    return mapa
  }, [marcas, filasPorGrupo, horarioDe])

  /** Horario real de un turno extra marcado (resuelve «Automático»). */
  const horarioDelExtra = useCallback(
    (vehiculoId: string, fila: Fila, dia: string, elegido: string) => {
      if (elegido !== HORARIO_AUTO) return elegido
      const guardado = (turnosPorPersonaDia.get(`${fila.trabajadorId}|${dia}`) ?? []).find((t) => !t.esTurnoExtra && !seQuita(t))
      const otro = (guardado && horaDe(guardado)) ?? nuevosNormales.get(`${fila.trabajadorId}|${dia}`) ?? null
      return horarioExtraAutomatico(otro, horarioDe(vehiculoId, fila))
    },
    [turnosPorPersonaDia, seQuita, horaDe, nuevosNormales, horarioDe],
  )

  /** Recorre los turnos nuevos marcados (normales y extra) con su horario ya resuelto. */
  const nuevosMarcados = useMemo(() => {
    const lista: { clave: string; vehiculoId: string; fila: Fila; dia: string; horario: string; esTurnoExtra: boolean }[] = []
    const agregar = (clave: string, esTurnoExtra: boolean, elegido?: string) => {
      const [vehiculoId, trabajadorId, dia] = clave.split('|')
      const fila = filasPorGrupo.get(vehiculoId)?.find((f) => f.trabajadorId === trabajadorId)
      if (!fila) return
      const horario = esTurnoExtra ? horarioDelExtra(vehiculoId, fila, dia, elegido ?? HORARIO_AUTO) : horarioDe(vehiculoId, fila)
      lista.push({ clave, vehiculoId, fila, dia, horario, esTurnoExtra })
    }
    for (const [clave, marca] of marcas.normal) if (marca === 'crear') agregar(clave, false)
    for (const [clave, marca] of marcas.extra) if (marca.tipo === 'crear') agregar(clave, true, marca.horario)
    return lista
  }, [marcas, filasPorGrupo, horarioDe, horarioDelExtra])

  // ── Ocupación de cada unidad por día y jornada (para el cupo) ──
  const ocupacion = useMemo(() => {
    const mapa = new Map<string, { DIURNO: number; NOCTURNO: number }>()
    const sumar = (vehiculoId: string, dia: string, tipo: string | null) => {
      if (tipo !== 'DIURNO' && tipo !== 'NOCTURNO') return
      const k = `${vehiculoId}|${dia}`
      const actual = mapa.get(k) ?? { DIURNO: 0, NOCTURNO: 0 }
      actual[tipo]++
      mapa.set(k, actual)
    }
    for (const t of turnos) {
      if (seQuita(t)) continue
      sumar(t.vehiculoId, t.fecha, jornadaDeHorario(horaDe(t)))
    }
    for (const n of nuevosMarcados) sumar(n.vehiculoId, n.dia, jornadaDeHorario(n.horario))
    return mapa
  }, [turnos, seQuita, horaDe, nuevosMarcados])

  // ── Resumen de cambios ──
  const resumen = useMemo(() => {
    let crear = 0
    let extras = 0
    let eliminar = 0
    const guardados = (clave: string, esExtra: boolean) => (turnosPorCelda.get(clave) ?? []).filter((t) => t.esTurnoExtra === esExtra).length
    for (const [clave, marca] of marcas.normal) {
      if (marca === 'crear') crear++
      else eliminar += guardados(clave, false)
    }
    for (const [clave, marca] of marcas.extra) {
      if (marca.tipo === 'crear') extras++
      else eliminar += guardados(clave, true)
    }
    const cambiar = cambiosHora.length
    return { crear: crear + extras, extras, cambiar, eliminar, total: crear + extras + cambiar + eliminar }
  }, [marcas, turnosPorCelda, cambiosHora])

  const hayCambios = resumen.total > 0

  // Avisar antes de salir con cambios sin guardar
  useEffect(() => {
    if (!hayCambios) return
    const avisar = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', avisar)
    return () => window.removeEventListener('beforeunload', avisar)
  }, [hayCambios])

  const areaDe = (g: GrupoUnidad) => areaGrupo[g.vehiculoId] ?? g.areaSugeridaId ?? ''

  // Unidades con turnos nuevos sin área elegida, y días que pasan del cupo
  const { unidadesSinArea, excesosCupo } = useMemo(() => {
    const sinArea = new Set<string>()
    const excesos: string[] = []
    const gruposConCambios = new Set<string>()
    for (const clave of [...marcas.normal.keys(), ...marcas.extra.keys()]) gruposConCambios.add(clave.split('|')[0])
    // Un cambio de hora solo mueve el cupo si pasa de día a noche o al revés
    for (const { turno, horario } of cambiosHora) {
      if (jornadaDeHorario(horario) !== turno.tipoTurno) gruposConCambios.add(turno.vehiculoId)
    }
    for (const n of nuevosMarcados) {
      const g = grupos.find((x) => x.vehiculoId === n.vehiculoId)
      if (g && !(areaGrupo[g.vehiculoId] ?? g.areaSugeridaId)) sinArea.add(g.codigo)
    }
    for (const g of grupos) {
      if (!gruposConCambios.has(g.vehiculoId)) continue
      for (const dia of dias) {
        const o = ocupacion.get(`${g.vehiculoId}|${dia}`)
        if (!o || dia < hoyIso) continue
        if (o.DIURNO > g.noPersonas) excesos.push(`${g.codigo} · ${formatearIsoCorto(dia)} (día: ${o.DIURNO}/${g.noPersonas})`)
        if (o.NOCTURNO > g.noPersonas) excesos.push(`${g.codigo} · ${formatearIsoCorto(dia)} (noche: ${o.NOCTURNO}/${g.noPersonas})`)
      }
    }
    return { unidadesSinArea: [...sinArea], excesosCupo: excesos }
  }, [marcas, cambiosHora, nuevosMarcados, grupos, areaGrupo, ocupacion, dias, hoyIso])

  const descartar = () => {
    setMarcas(sinMarcas())
    setErrores(new Map())
    setMensajeError(null)
    setPermitirCupoExtra(false)
  }

  const guardar = () => {
    const crear: TurnoNuevoProgramacion[] = []
    const eliminarIds: string[] = []
    const idsDe = (clave: string, esExtra: boolean) => (turnosPorCelda.get(clave) ?? []).filter((t) => t.esTurnoExtra === esExtra).map((t) => t.id)
    for (const [clave, marca] of marcas.normal) if (marca === 'eliminar') eliminarIds.push(...idsDe(clave, false))
    for (const [clave, marca] of marcas.extra) if (marca.tipo === 'eliminar') eliminarIds.push(...idsDe(clave, true))
    for (const n of nuevosMarcados) {
      const g = grupos.find((x) => x.vehiculoId === n.vehiculoId)
      if (!g) continue
      crear.push({ asignadoId: n.fila.trabajadorId, vehiculoId: n.vehiculoId, fecha: n.dia, horario: n.horario, areaId: areaDe(g), esTurnoExtra: n.esTurnoExtra })
    }

    const cambiar = cambiosHora.map(({ turno, horario }) => ({ id: turno.id, horario }))

    startTransition(async () => {
      let resultado: Awaited<ReturnType<typeof guardarProgramacion>>
      try {
        resultado = await guardarProgramacion({ crear, cambiar, eliminarIds, permitirCupoExtra })
      } catch {
        setMensajeError('No pudimos confirmar el guardado. Revisa tu conexión y actualiza la página para comprobar los turnos antes de intentarlo de nuevo.')
        setConfirmar(false)
        return
      }
      setConfirmar(false)
      if (resultado.ok) {
        notify(resultado.mensaje)
        descartar()
      } else {
        setMensajeError(resultado.mensaje)
        setErrores(new Map(resultado.errores.map((e: ErrorProgramacion) => [e.clave, e.motivo])))
      }
    })
  }

  // ── Filtro de búsqueda ──
  const texto = normalizar(busqueda)
  const gruposVisibles = grupos
    .map((g) => {
      const filas = filasPorGrupo.get(g.vehiculoId) ?? []
      if (!texto || normalizar(g.codigo).includes(texto)) return { g, filas }
      return { g, filas: filas.filter((f) => normalizar(f.nombre).includes(texto)) }
    })
    .filter(({ g, filas }) => filas.length > 0 || !texto || normalizar(g.codigo).includes(texto))

  const columnas = dias.length + 3
  // Celdas más grandes cuando hay pocos días; con muchos días se dejan compactas
  const altoCelda = dias.length <= 7 ? 'h-10 text-sm' : dias.length <= 14 ? 'h-9 text-xs' : 'h-8 text-xs'
  return (
    <div className="space-y-5 pb-24">
      <PageHeading
        icon={CalendarRange}
        title="Programación por unidad"
        description="Marca qué días trabaja cada persona, agrupadas por su unidad, como en el programa de turnos de Excel."
      />

      {/* ── Periodo, búsqueda y leyenda ── */}
      <Card>
        <CardContent className="space-y-4">
          <SelectorPeriodo periodo={periodo} totalDias={dias.length} hayCambios={hayCambios} idBase="prog">
            <div className="w-full space-y-1.5 lg:w-80">
              <Label htmlFor="prog-busqueda">Buscar unidad o persona</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id="prog-busqueda" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Ej. A-111 o Raúl" className="pl-9" />
              </div>
            </div>
          </SelectorPeriodo>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-8 items-center justify-center rounded border font-semibold ${CLASES_CELDA.guardado}`}>12</span> Trabaja (guardado)</span>
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-8 items-center justify-center rounded font-semibold ${CLASES_CELDA.nuevo}`}>12</span> Nuevo, sin guardar</span>
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-8 items-center justify-center rounded border font-semibold ${CLASES_CELDA.descanso}`}>D</span> Descansa</span>
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-8 items-center justify-center rounded font-semibold ${CLASES_CELDA.eliminar}`}>12</span> Se quitará al guardar</span>
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-8 items-center justify-center rounded border ${CLASES_CELDA.otra}`}>A-1</span> Turno en otra unidad</span>
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-9 items-center justify-center rounded text-[9px] font-semibold ${CLASE_HORA_CAMBIADA}`}>21-09</span> Hora cambiada, sin guardar</span>
            <span className="flex items-center gap-1.5"><span className={`inline-flex h-6 w-8 items-center justify-center rounded border font-semibold ${CLASES_EXTRA.guardado}`}>E</span> Turno extra</span>
            <span className="flex items-center gap-1.5"><span className={`relative inline-flex h-6 w-8 items-center justify-center rounded border font-semibold ${CLASES_CELDA.guardado}`}>12<span className={`absolute -bottom-1.5 -left-1 rounded-sm px-0.5 text-[8px] leading-tight font-bold ${CLASES_INSIGNIA_EXTRA.guardado}`}>E</span></span> Doble jornada (turno + turno extra)</span>
            <span className="flex items-center gap-1.5"><span className={`relative inline-flex h-6 w-8 items-center justify-center rounded border font-semibold ${CLASES_CELDA.guardado}`}>12<span className="absolute -top-1.5 -right-1 rounded-sm bg-[#F59E0B] px-0.5 text-[8px] leading-tight font-bold text-white">+2h</span></span> Con horas extra (se registran en Horas extra)</span>
          </div>
          {/* Qué hace el clic: marcar turno normal, marcar turno extra o cambiar la hora */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
            <span id="prog-modo" className="text-xs font-semibold">Al hacer clic:</span>
            <div role="radiogroup" aria-labelledby="prog-modo" className="inline-flex rounded-md border border-border bg-card p-0.5">
              {([
                ['normal', '12', 'Turno normal'],
                ['extra', 'E', 'Turno extra'],
                ['horario', '', 'Cambiar hora'],
              ] as const).map(([valor, corto, texto]) => (
                <button
                  key={valor}
                  type="button"
                  role="radio"
                  aria-checked={modo === valor}
                  onClick={() => setModo(valor)}
                  className={`flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors ${modo === valor ? (valor === 'extra' ? 'bg-[#5E35B1] text-white' : 'bg-primary text-primary-foreground') : 'text-muted-foreground hover:bg-muted'}`}
                >
                  {valor === 'extra' ? <Zap className="size-3.5" aria-hidden="true" /> : valor === 'horario' ? <Clock className="size-3.5" aria-hidden="true" /> : <span className="font-bold">{corto}</span>}
                  {texto}
                </button>
              ))}
            </div>
            {modo === 'extra' && (
              <>
                <label className="flex items-center gap-1.5 text-xs font-medium">
                  Horario del extra
                  <select
                    value={horarioExtraElegido}
                    onChange={(e) => setHorarioExtraElegido(e.target.value)}
                    className="h-8 rounded-md border border-input bg-card px-2 text-xs"
                  >
                    <option value={HORARIO_AUTO}>Automático (jornada contraria)</option>
                    <optgroup label="Diurno">
                      {HORARIOS_DIURNOS.map((h) => <option key={h} value={h}>{obtenerEtiquetaHorario(h)}</option>)}
                    </optgroup>
                    <optgroup label="Nocturno">
                      {HORARIOS_NOCTURNOS.map((h) => <option key={h} value={h}>{obtenerEtiquetaHorario(h)}</option>)}
                    </optgroup>
                  </select>
                </label>
                <p className="basis-full text-xs text-muted-foreground">
                  Marca el día en la unidad donde hará el turno extra (puede ser otra unidad). En automático se usa la jornada contraria a su turno de ese día sin que se traslape
                  (ej. 06:00–18:00 → 18:00–06:00); si ese día descansa, se usa el horario de su fila. Las celdas que ya tienen turno extra se quitan con otro clic.
                </p>
              </>
            )}
            {modo === 'horario' && (
              <p className="basis-full text-xs text-muted-foreground">
                Cada celda muestra la hora de su turno. Haz clic en un turno guardado y elige la hora correcta: no hace falta quitarlo y volver a crearlo.
                Los turnos nuevos sin guardar toman la hora de la columna <strong>Horario</strong>.
              </p>
            )}
          </div>

          <p className="text-xs text-muted-foreground">
            Haz clic en un día para cambiar entre <strong>12</strong> y <strong>D</strong>, o mantén presionado y arrastra para marcar varios. Con{' '}
            <Repeat className="inline size-3.5" aria-hidden="true" /> aplicas una rotación (ej. 4 días trabaja, 2 descansa).
            Con <strong>clic derecho</strong> sobre un turno guardado cambias su hora. Los días pasados no se pueden cambiar.
            {sinUnidadFija > 0 && <> Hay {sinUnidadFija} {sinUnidadFija === 1 ? 'persona' : 'personas'} sin unidad fija: agrégalas a una unidad con <UserPlus className="inline size-3.5" aria-hidden="true" />.</>}
          </p>
        </CardContent>
      </Card>

      {mensajeError && (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <p className="flex items-start gap-2 font-medium"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{mensajeError}</p>
          {errores.size > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-10 text-xs">
              {[...errores.values()].slice(0, 12).map((m, i) => <li key={i}>{m}</li>)}
              {errores.size > 12 && <li>… y {errores.size - 12} más (marcadas en rojo en la tabla).</li>}
            </ul>
          )}
        </div>
      )}

      {/* ── Cuadrícula ── */}
      {/* Sin overflow-hidden (como la Card) para que el encabezado de días quede fijo al bajar la página */}
      <div className="rounded-xl bg-card text-sm text-card-foreground ring-1 ring-foreground/10 overflow-clip">
        {desborda && (
          <div
            ref={barraRef}
            onScroll={() => moverDesde(barraRef.current, contenedorRef.current)}
            className="sticky top-0 z-40 overflow-x-auto border-b border-border bg-card"
            aria-hidden="true"
            title="Desplazar los días a los lados"
          >
            <div style={{ width: anchoTabla, height: 1 }} />
          </div>
        )}
        <div
          ref={contenedorRef}
          onScroll={() => moverDesde(contenedorRef.current, barraRef.current)}
          className={desborda ? 'overflow-x-auto' : ''}
        >
          <table ref={tablaRef} className="w-full border-separate border-spacing-0 text-sm select-none">
            <thead>
              <tr>
                <th scope="col" className="sticky top-0 left-0 z-30 w-[210px] min-w-[210px] border-b border-r border-border bg-card px-3 py-2 text-left text-xs font-semibold">Nombre</th>
                <th scope="col" className="sticky top-0 z-20 w-[130px] min-w-[130px] border-b border-border bg-card px-2 py-2 text-left text-xs font-semibold">Horario</th>
                {dias.map((dia) => {
                  const ds = diaSemana(dia)
                  const finDeSemana = ds === 0 || ds === 6
                  const esHoy = dia === hoyIso
                  return (
                    <th
                      key={dia}
                      scope="col"
                      title={`${NOMBRES_DIA[ds]} ${formatearIsoCorto(dia)}`}
                      className={`sticky top-0 z-20 min-w-10 border-b border-border px-0.5 py-1.5 text-center text-[10px] font-semibold leading-tight ${esHoy ? 'bg-primary text-primary-foreground' : finDeSemana ? 'bg-[#FDEEEF] text-[#C62828] dark:bg-[#33202A] dark:text-[#F59C9C]' : 'bg-card text-muted-foreground'}`}
                    >
                      {DIAS_SEMANA[ds]}
                      <span className="block text-[13px] text-inherit">{Number(dia.slice(8))}</span>
                    </th>
                  )
                })}
                <th scope="col" className="sticky top-0 z-20 w-[56px] min-w-[56px] border-b border-l border-border bg-card px-2 py-2 text-center text-xs font-semibold" title="Días que trabaja en el periodo">Días</th>
              </tr>
            </thead>

            {gruposVisibles.length === 0 && (
              <tbody>
                <tr><td colSpan={columnas} className="px-4 py-10 text-center text-sm text-muted-foreground">No hay unidades ni personas que coincidan con la búsqueda.</td></tr>
              </tbody>
            )}

            {gruposVisibles.map(({ g, filas }) => {
              const area = areaDe(g)
              const hayNoche = filas.some((f) => jornadaDeHorario(horarioDe(g.vehiculoId, f)) === 'NOCTURNO')
                || turnos.some((t) => t.vehiculoId === g.vehiculoId && jornadaDeHorario(horaDe(t)) === 'NOCTURNO')
              return (
                <tbody key={g.vehiculoId}>
                  {/* Encabezado de la unidad */}
                  <tr>
                    <td colSpan={columnas} className="border-b border-t-2 border-t-primary/25 border-b-border bg-secondary p-0">
                      <div className="sticky left-0 flex w-fit max-w-[100vw] flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                        <span className="text-base font-bold text-primary">{g.codigo}</span>
                        <span className="text-xs text-muted-foreground">{g.tipo === 'CAMION' ? 'Camión' : 'Carro'} · cupo {g.noPersonas} por jornada</span>
                        {!g.disponible && (
                          <Badge variant="outline" className="status-warning" title="Solo se pueden quitar turnos; para crear nuevos, la unidad debe estar Disponible">
                            {g.estadoLabel} · sin turnos nuevos
                          </Badge>
                        )}
                        <label className="flex items-center gap-1.5 text-xs font-medium">
                          Área
                          <select
                            value={area}
                            onChange={(e) => setAreaGrupo((prev) => ({ ...prev, [g.vehiculoId]: e.target.value }))}
                            className={`h-8 rounded-md border bg-card px-2 text-xs ${!area && unidadesSinArea.includes(g.codigo) ? 'border-destructive ring-2 ring-destructive/30' : 'border-input'}`}
                            aria-label={`Área de la unidad ${g.codigo}`}
                          >
                            <option value="">Elige el área…</option>
                            {areas.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                          </select>
                        </label>
                        {g.disponible && (
                          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => setAgregarEn(g)}>
                            <UserPlus className="size-4" aria-hidden="true" /> Agregar persona
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>

                  {filas.length === 0 && (
                    <tr><td colSpan={columnas} className="border-b border-border px-3 py-3 text-xs text-muted-foreground">Esta unidad no tiene personal fijo. Usa «Agregar persona» para programar a alguien en ella.</td></tr>
                  )}

                  {filas.map((fila) => {
                    const horario = horarioDe(g.vehiculoId, fila)
                    let diasTrabajo = 0
                    return (
                      <tr key={fila.trabajadorId} className="group">
                        <th scope="row" className="sticky left-0 z-10 border-b border-r border-border bg-card px-3 py-1 text-left font-normal group-hover:bg-muted">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="max-w-[150px] truncate text-[13px] font-medium" title={fila.nombre}>{fila.nombre}</p>
                              {(fila.origen !== 'fijo' || !fila.activo) && (
                                <p className="text-[10px] text-muted-foreground">
                                  {!fila.activo ? 'No activo' : fila.origen === 'agregado' ? 'Agregado (sin guardar)' : 'Unidad fija distinta'}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0">
                              {g.disponible && fila.activo && (
                                <Button type="button" variant="ghost" size="icon" className="size-7" title="Aplicar rotación" aria-label={`Aplicar rotación a ${fila.nombre}`} onClick={() => setPatronPara({ grupo: g, fila })}>
                                  <Repeat className="size-3.5" />
                                </Button>
                              )}
                              {fila.origen === 'agregado' && !dias.some((d) => { const c = claveCelda(g.vehiculoId, fila.trabajadorId, d); return marcas.normal.has(c) || marcas.extra.has(c) }) && (
                                <Button type="button" variant="ghost" size="icon" className="size-7" title="Quitar de esta unidad" aria-label={`Quitar a ${fila.nombre} de ${g.codigo}`} onClick={() => setAgregados((prev) => ({ ...prev, [g.vehiculoId]: (prev[g.vehiculoId] ?? []).filter((id) => id !== fila.trabajadorId) }))}>
                                  <X className="size-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>
                        </th>
                        <td className="border-b border-border px-1.5 py-1 group-hover:bg-muted">
                          <select
                            value={horario}
                            disabled={!g.disponible || !fila.activo}
                            onChange={(e) => setHorarioFila((prev) => ({ ...prev, [claveFila(g.vehiculoId, fila.trabajadorId)]: e.target.value }))}
                            className="h-7 w-full rounded-md border border-input bg-card px-1 text-xs disabled:opacity-60"
                            aria-label={`Horario de ${fila.nombre} para los días nuevos`}
                            title="Horario de los días nuevos que marques en esta fila"
                          >
                            <optgroup label="Diurno">
                              {HORARIOS_DIURNOS.map((h) => <option key={h} value={h}>{obtenerEtiquetaHorario(h)}</option>)}
                            </optgroup>
                            <optgroup label="Nocturno">
                              {HORARIOS_NOCTURNOS.map((h) => <option key={h} value={h}>{obtenerEtiquetaHorario(h)}</option>)}
                            </optgroup>
                          </select>
                        </td>
                        {dias.map((dia) => {
                          const { clave, normal, extra, normales, extras, marcaExtra, otras, editableNormal, editableExtra, conHoraEditable } = infoCelda(g, fila, dia)
                          const editable = modo === 'horario' ? conHoraEditable.length > 0 : modo === 'extra' ? editableExtra : editableNormal
                          const activa = modo === 'extra' ? extra : normal
                          const error = errores.get(clave)
                          const pasado = dia < hoyIso
                          if (trabaja(normal) || trabaja(extra)) diasTrabajo++
                          const fechaTexto = `${NOMBRES_DIA[diaSemana(dia)]} ${formatearIsoCorto(dia)}`
                          const minutosExtra = horasExtra[`${fila.trabajadorId}|${dia}`] ?? 0
                          const textoExtra = minutosExtra > 0 ? ` · horas extra: ${formatearDuracion(minutosExtra)}` : ''
                          const describir = (lista: TurnoCelda[]) =>
                            lista.map((t) => `${obtenerEtiquetaHorario(horaDe(t))}${horaNueva.has(t.id) ? ` (antes ${obtenerEtiquetaHorario(t.horario)}, sin guardar)` : ''} · ${t.areaNombre}${t.esCupoExtra ? ' · cupo extra' : ''}`).join(' y ')
                          const partes: string[] = []
                          if (normal === 'guardado') partes.push(`trabaja ${describir(normales)}`)
                          if (normal === 'nuevo') partes.push(`trabaja ${obtenerEtiquetaHorario(horario)} (nuevo, sin guardar)`)
                          if (normal === 'eliminar') partes.push('se quitará el turno al guardar')
                          if (extra === 'guardado') partes.push(`turno extra ${describir(extras)}`)
                          if (extra === 'nuevo' && marcaExtra?.tipo === 'crear') {
                            partes.push(`turno extra ${obtenerEtiquetaHorario(horarioDelExtra(g.vehiculoId, fila, dia, marcaExtra.horario))} (nuevo, sin guardar)`)
                          }
                          if (extra === 'eliminar') partes.push('se quitará el turno extra al guardar')
                          if (otras.length > 0) partes.push(`tiene turno en la unidad ${otras.map((t) => `${t.vehiculoCodigo} (${obtenerEtiquetaHorario(horaDe(t))}${t.esTurnoExtra ? ', extra' : ''})`).join(', ')}`)
                          const detalle = partes.join('; ') || 'descansa'
                          // Lo que se ve: el turno normal manda; si solo hay extra, la celda es morada con «E»
                          const normalCambiado = normales.some((t) => horaNueva.has(t.id))
                          const extraCambiado = extras.some((t) => horaNueva.has(t.id))
                          const [claseCelda, simbolo] =
                            normal !== 'vacio' ? [normalCambiado ? CLASE_HORA_CAMBIADA : CLASES_CELDA[normal], '12']
                            : extra !== 'vacio' ? [extraCambiado ? CLASE_HORA_CAMBIADA : CLASES_EXTRA[extra], 'E']
                            : otras.length > 0 ? [CLASES_CELDA.otra, otras[0].vehiculoCodigo]
                            : [CLASES_CELDA.descanso, pasado ? '·' : 'D']
                          // En modo «Cambiar hora», o si la hora cambió, se ve la hora en lugar de 12/E
                          const horas = [
                            ...(modo === 'horario' || normalCambiado ? normales.map(horaDe) : []),
                            ...(modo === 'horario' && normal === 'nuevo' ? [horario] : []),
                            ...(modo === 'horario' || extraCambiado ? extras.map(horaDe) : []),
                            ...(modo === 'horario' && extra === 'nuevo' && marcaExtra?.tipo === 'crear' ? [horarioDelExtra(g.vehiculoId, fila, dia, marcaExtra.horario)] : []),
                          ]
                          const contenido = horas.length > 0
                            ? <span className="flex flex-col text-[10px] leading-[1.15] tracking-tight tabular-nums">{horas.map((h, i) => <span key={i}>{horaCelda(h)}</span>)}</span>
                            : simbolo
                          const insigniaExtra = normal !== 'vacio' && extra !== 'vacio' ? extra : null
                          return (
                            <td key={dia} className={`border-b border-border p-0.5 ${diaSemana(dia) === 0 ? 'border-r border-r-border' : ''}`}>
                              <button
                                type="button"
                                data-dia={dia}
                                aria-pressed={modo === 'horario' ? undefined : trabaja(activa)}
                                aria-haspopup={modo === 'horario' ? 'dialog' : undefined}
                                aria-disabled={!editable}
                                aria-label={`${fila.nombre}, ${fechaTexto}: ${detalle}${textoExtra}${error ? `. Error: ${error}` : ''}`}
                                title={`${fechaTexto}: ${detalle}${textoExtra}${error ? `\n⚠ ${error}` : ''}`}
                                onPointerDown={(e) => alPresionar(e, g, fila, dia)}
                                onPointerEnter={() => alEntrar(g, fila, dia)}
                                onClick={(e) => alClic(e, g, fila, dia)}
                                onContextMenu={(e) => alClicDerecho(e, g, fila, dia)}
                                className={`relative flex ${altoCelda} w-full min-w-9 items-center justify-center rounded border font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${claseCelda} ${editable ? 'cursor-pointer hover:brightness-95' : 'cursor-not-allowed'} ${pasado ? 'opacity-45' : ''} ${error ? 'ring-2 ring-destructive ring-offset-1' : ''}`}
                              >
                                {contenido}
                                {insigniaExtra && (
                                  <span aria-hidden="true" className={`absolute -bottom-1.5 -left-1 rounded-sm px-0.5 text-[8px] leading-tight font-bold ${CLASES_INSIGNIA_EXTRA[insigniaExtra]}`}>
                                    E
                                  </span>
                                )}
                                {minutosExtra > 0 && (
                                  <span aria-hidden="true" className="absolute -top-1.5 -right-1 rounded-sm bg-[#F59E0B] px-0.5 text-[8px] leading-tight font-bold text-white no-underline">
                                    +{minutosExtra % 60 === 0 ? minutosExtra / 60 : (minutosExtra / 60).toFixed(1)}h
                                  </span>
                                )}
                              </button>
                            </td>
                          )
                        }).concat(
                          <td key="total" className="border-b border-l border-border px-2 text-center text-xs font-semibold tabular-nums group-hover:bg-muted">{diasTrabajo}</td>,
                        )}
                      </tr>
                    )
                  })}

                  {/* Ocupación de la unidad por día */}
                  {filas.length > 0 && (
                    <tr>
                      <th scope="row" colSpan={2} className="sticky left-0 z-10 border-b border-border bg-muted px-3 py-1 text-left text-[11px] font-medium text-muted-foreground">
                        En la unidad {hayNoche ? '(día / noche)' : '(personas por día)'} · cupo {g.noPersonas}
                      </th>
                      {dias.map((dia) => {
                        const o = ocupacion.get(`${g.vehiculoId}|${dia}`) ?? { DIURNO: 0, NOCTURNO: 0 }
                        const color = (n: number) => (n > g.noPersonas ? 'text-destructive font-bold' : n === g.noPersonas ? 'text-(--verde-ok) font-semibold' : 'text-muted-foreground')
                        return (
                          <td key={dia} className="border-b border-border bg-muted px-0 py-1 text-center text-[10px] leading-tight tabular-nums" title={`Día: ${o.DIURNO} de ${g.noPersonas} · Noche: ${o.NOCTURNO} de ${g.noPersonas}`}>
                            <span className={color(o.DIURNO)}>{o.DIURNO}</span>
                            {hayNoche && <span className={`block ${color(o.NOCTURNO)}`}>{o.NOCTURNO}</span>}
                          </td>
                        )
                      })}
                      <td className="border-b border-l border-border bg-muted" />
                    </tr>
                  )}
                </tbody>
              )
            })}
          </table>
        </div>
      </div>

      {/* ── Barra de guardado ── */}
      {hayCambios && (
        <div className="sticky bottom-3 z-40 flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_12px_40px_var(--sombra-dialogo)] sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm">
            <strong>{resumen.crear}</strong> {resumen.crear === 1 ? 'turno nuevo' : 'turnos nuevos'}
            {resumen.extras > 0 && <span className="text-[#5E35B1] dark:text-[#CBB8F2]"> ({resumen.extras} {resumen.extras === 1 ? 'turno extra' : 'turnos extra'})</span>} ·{' '}
            {resumen.cambiar > 0 && <><strong>{resumen.cambiar}</strong> {resumen.cambiar === 1 ? 'cambio de hora' : 'cambios de hora'} · </>}
            <strong>{resumen.eliminar}</strong> {resumen.eliminar === 1 ? 'turno a quitar' : 'turnos a quitar'}
            <span className="text-muted-foreground"> · sin guardar</span>
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={descartar} disabled={isPending}>
              <Undo2 className="size-4" aria-hidden="true" /> Descartar
            </Button>
            <Button type="button" onClick={() => setConfirmar(true)} disabled={isPending}>
              <Save className="size-4" aria-hidden="true" /> Guardar programación
            </Button>
          </div>
        </div>
      )}

      {/* ── Confirmación ── */}
      <Dialog open={confirmar} onOpenChange={(abrir) => !isPending && setConfirmar(abrir)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Guardar programación</DialogTitle>
            <DialogDescription>
              Se validan las mismas reglas que al crear un turno uno por uno. Si alguna celda no cumple, no se guarda nada y se marcan en rojo.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1 text-sm">
            <li>
              Turnos nuevos: <strong>{resumen.crear}</strong>
              {resumen.extras > 0 && <> (de ellos <strong>{resumen.extras}</strong> {resumen.extras === 1 ? 'turno extra' : 'turnos extra'})</>}
            </li>
            {cambiosHora.length > 0 && (
              <li>
                Cambios de hora: <strong>{cambiosHora.length}</strong>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                  {cambiosHora.slice(0, 8).map(({ turno: t, horario }) => (
                    <li key={t.id}>
                      {trabajadoresPorId.get(t.asignadoId)?.nombre ?? t.asignadoNombre}, {t.vehiculoCodigo}, {formatearIsoCorto(t.fecha)}: de {obtenerEtiquetaHorario(t.horario)} a <strong className="text-foreground">{obtenerEtiquetaHorario(horario)}</strong>
                    </li>
                  ))}
                  {cambiosHora.length > 8 && <li>… y {cambiosHora.length - 8} más</li>}
                </ul>
              </li>
            )}
            <li>Turnos que se quitan: <strong>{resumen.eliminar}</strong></li>
          </ul>
          {unidadesSinArea.length > 0 && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              Elige el área de {unidadesSinArea.length === 1 ? 'la unidad' : 'las unidades'} {unidadesSinArea.join(', ')} antes de guardar.
            </p>
          )}
          {excesosCupo.length > 0 && (
            <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              <p className="font-medium">Estos días pasan del cupo de la unidad:</p>
              <ul className="list-disc pl-5 text-xs">
                {excesosCupo.slice(0, 8).map((x) => <li key={x}>{x}</li>)}
                {excesosCupo.length > 8 && <li>… y {excesosCupo.length - 8} más</li>}
              </ul>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={permitirCupoExtra} onChange={(e) => setPermitirCupoExtra(e.target.checked)} />
                <span>Autorizar <strong>cupo extra</strong> en esos días (quedará registrado en cada turno).</span>
              </label>
            </div>
          )}
          <DialogFooter className="dashboard-form-footer">
            <Button type="button" variant="outline" onClick={() => setConfirmar(false)} disabled={isPending}>Volver</Button>
            <Button
              type="button"
              onClick={guardar}
              disabled={isPending || unidadesSinArea.length > 0 || (excesosCupo.length > 0 && !permitirCupoExtra)}
            >
              {isPending ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Save className="size-4" aria-hidden="true" />}
              {isPending ? 'Guardando…' : 'Guardar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {patronPara && (
        <DialogoPatron
          key={`${patronPara.grupo.vehiculoId}|${patronPara.fila.trabajadorId}`}
          grupo={patronPara.grupo}
          fila={patronPara.fila}
          dias={dias}
          hoyIso={hoyIso}
          onCerrar={() => setPatronPara(null)}
          onAplicar={(decidir) => {
            const { grupo, fila } = patronPara
            aplicar((s) => {
              dias.forEach((dia, i) => {
                const trabajaDia = decidir(i)
                if (trabajaDia !== null) fijarCelda(s, grupo, fila, dia, trabajaDia, 'normal')
              })
            })
            setPatronPara(null)
          }}
        />
      )}

      {cambiarHoraEn && (
        <DialogoHora
          key={claveCelda(cambiarHoraEn.grupo.vehiculoId, cambiarHoraEn.fila.trabajadorId, cambiarHoraEn.dia)}
          codigo={cambiarHoraEn.grupo.codigo}
          nombre={cambiarHoraEn.fila.nombre}
          dia={cambiarHoraEn.dia}
          turnos={dias.flatMap((d) => infoCelda(cambiarHoraEn.grupo, cambiarHoraEn.fila, d).conHoraEditable)}
          horaDe={horaDe}
          onCerrar={() => setCambiarHoraEn(null)}
          onAplicar={(ids, horario) => {
            aplicar((s) => { for (const id of ids) s.horario.set(id, horario) })
            setCambiarHoraEn(null)
          }}
        />
      )}

      {agregarEn && (
        <DialogoAgregar
          grupo={agregarEn}
          opciones={trabajadores.filter((t) => !(filasPorGrupo.get(agregarEn.vehiculoId) ?? []).some((f) => f.trabajadorId === t.id))}
          onCerrar={() => setAgregarEn(null)}
          onAgregar={(id) => {
            setAgregados((prev) => ({ ...prev, [agregarEn.vehiculoId]: [...(prev[agregarEn.vehiculoId] ?? []), id] }))
            setAgregarEn(null)
          }}
        />
      )}
    </div>
  )
}

// ── Rotación (patrón) para una fila ─────────────────────────────────────────

function DialogoPatron({ grupo, fila, dias, hoyIso, onCerrar, onAplicar }: {
  grupo: GrupoUnidad
  fila: Fila
  dias: string[]
  hoyIso: string
  onCerrar: () => void
  /** decidir(i) → true trabaja, false descansa, null no tocar ese día. */
  onAplicar: (decidir: (indice: number) => boolean | null) => void
}) {
  const primerDiaEditable = Math.max(0, dias.findIndex((d) => d >= hoyIso))
  const [trabaja, setTrabaja] = useState('4')
  const [descansa, setDescansa] = useState('2')
  const [inicio, setInicio] = useState(String(primerDiaEditable))
  const n = Number(trabaja)
  const m = Number(descansa)
  const valido = Number.isInteger(n) && Number.isInteger(m) && n >= 1 && n <= 31 && m >= 0 && m <= 31

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && onCerrar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rotación · {fila.nombre}</DialogTitle>
          <DialogDescription>
            Marca automáticamente los días de {grupo.codigo} a partir del día que elijas, repitiendo «trabaja N días, descansa M días» hasta el final del periodo. Los días anteriores y los ya pasados no se tocan.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="patron-trabaja">Trabaja (días)</Label>
            <Input id="patron-trabaja" type="number" min={1} max={31} value={trabaja} onChange={(e) => setTrabaja(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="patron-descansa">Descansa (días)</Label>
            <Input id="patron-descansa" type="number" min={0} max={31} value={descansa} onChange={(e) => setDescansa(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="patron-inicio">Empieza a trabajar el</Label>
            <select id="patron-inicio" value={inicio} onChange={(e) => setInicio(e.target.value)} className="h-9 w-full rounded-md border border-input bg-card px-2 text-sm">
              {dias.map((d, i) => (
                <option key={d} value={i} disabled={d < hoyIso}>{NOMBRES_DIA[diaSemana(d)]} {formatearIsoCorto(d)}</option>
              ))}
            </select>
          </div>
        </div>
        {!valido && <p role="alert" className="text-sm text-destructive">Escribe días enteros: trabaja de 1 a 31 y descansa de 0 a 31.</p>}
        <DialogFooter className="dashboard-form-footer flex-wrap">
          <Button type="button" variant="outline" onClick={() => onAplicar(() => false)} title="Quita todos los días de esta fila (desde hoy)">
            Todo descanso
          </Button>
          <Button type="button" variant="outline" onClick={() => onAplicar(() => true)} title="Marca todos los días de esta fila (desde hoy)">
            Todo trabaja
          </Button>
          <Button
            type="button"
            disabled={!valido}
            onClick={() => {
              const desde = Number(inicio)
              onAplicar((i) => (i < desde ? null : diaTrabajaEnPatron(i, desde, n, m)))
            }}
          >
            <Repeat className="size-4" aria-hidden="true" /> Aplicar rotación
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Cambiar la hora de turnos ya guardados ──────────────────────────────────

function DialogoHora({ codigo, nombre, dia, turnos, horaDe, onCerrar, onAplicar }: {
  codigo: string
  nombre: string
  dia: string
  /** Turnos de esa persona en la unidad, en el periodo visible, que se pueden cambiar. */
  turnos: TurnoCelda[]
  horaDe: (t: TurnoCelda) => string
  onCerrar: () => void
  onAplicar: (ids: string[], horario: string) => void
}) {
  const delDia = turnos.filter((t) => t.fecha === dia)
  const [turnoId, setTurnoId] = useState(delDia[0]?.id ?? '')
  const [horario, setHorario] = useState('')
  const [otrosDias, setOtrosDias] = useState<string[]>([])
  const turno = delDia.find((t) => t.id === turnoId) ?? delDia[0]
  if (!turno) return null

  // Los otros días que se ofrecen son del mismo tipo (normal o extra) que el turno elegido
  const otros = turnos.filter((t) => t.id !== turno.id && t.fecha !== dia && t.esTurnoExtra === turno.esTurnoExtra)
  const todos = otros.length > 0 && otrosDias.length === otros.length
  const horaActual = horaDe(turno)
  const total = 1 + otrosDias.length
  const nombreTipo = (t: TurnoCelda) => (t.esTurnoExtra ? 'Turno extra' : 'Turno normal')

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && onCerrar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cambiar hora · {nombre}</DialogTitle>
          <DialogDescription>
            {codigo}, {NOMBRES_DIA[diaSemana(dia)]} {formatearIsoCorto(dia)}. {nombreTipo(turno)} de {obtenerEtiquetaHorario(horaActual)}.
          </DialogDescription>
        </DialogHeader>

        {delDia.length > 1 && (
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Ese día tiene dos turnos. ¿Cuál cambias?</legend>
            <div className="flex flex-wrap gap-2">
              {delDia.map((t) => (
                <label key={t.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-input px-3 py-2 text-sm has-checked:border-primary has-checked:bg-primary/5">
                  <input type="radio" name="hora-turno" checked={t.id === turno.id} onChange={() => { setTurnoId(t.id); setHorario(''); setOtrosDias([]) }} />
                  {nombreTipo(t)} ({obtenerEtiquetaHorario(horaDe(t))})
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Hora nueva</legend>
          <div className="grid grid-cols-2 gap-x-3">
            {([['Día', HORARIOS_DIURNOS], ['Noche', HORARIOS_NOCTURNOS]] as const).map(([titulo, opciones]) => (
              <div key={titulo} className="space-y-1.5">
                <p className="text-xs text-muted-foreground">{titulo}</p>
                {opciones.map((h) => (
                  <label key={h} className="flex cursor-pointer items-center gap-2 rounded-md border border-input px-3 py-2 text-sm tabular-nums has-checked:border-primary has-checked:bg-primary/5 has-checked:font-semibold">
                    <input type="radio" name="hora-nueva" value={h} checked={(horario || horaActual) === h} onChange={() => setHorario(h)} />
                    {obtenerEtiquetaHorario(h)}
                  </label>
                ))}
              </div>
            ))}
          </div>
        </fieldset>

        {otros.length > 0 && (
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Aplicar también a otros días (opcional)</legend>
            <div className="flex flex-wrap gap-1.5">
              {otros.map((t) => (
                <label key={t.id} className="flex cursor-pointer items-center gap-1.5 rounded-md border border-input px-2 py-1 text-xs tabular-nums has-checked:border-primary has-checked:bg-primary/5" title={`Ahora: ${obtenerEtiquetaHorario(horaDe(t))}`}>
                  <input
                    type="checkbox"
                    checked={otrosDias.includes(t.id)}
                    onChange={(e) => setOtrosDias((prev) => (e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id)))}
                  />
                  {DIAS_SEMANA[diaSemana(t.fecha)]} {Number(t.fecha.slice(8))} <span className="text-muted-foreground">({horaCelda(horaDe(t))})</span>
                </label>
              ))}
              {otros.length > 1 && (
                <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setOtrosDias(todos ? [] : otros.map((t) => t.id))}>
                  {todos ? 'Ninguno' : 'Todos'}
                </Button>
              )}
            </div>
          </fieldset>
        )}

        <DialogFooter className="dashboard-form-footer">
          <Button type="button" variant="outline" onClick={onCerrar}>Cancelar</Button>
          <Button
            type="button"
            disabled={(horario || horaActual) === horaActual && otrosDias.length === 0}
            onClick={() => onAplicar([turno.id, ...otrosDias], horario || horaActual)}
          >
            <Clock className="size-4" aria-hidden="true" /> {total === 1 ? 'Cambiar hora' : `Cambiar ${total} turnos`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Agregar una persona a una unidad (suplentes, personal sin unidad fija) ─────

function DialogoAgregar({ grupo, opciones, onCerrar, onAgregar }: {
  grupo: GrupoUnidad
  opciones: TrabajadorOpcion[]
  onCerrar: () => void
  onAgregar: (id: string) => void
}) {
  const [elegido, setElegido] = useState('')
  return (
    <Dialog open onOpenChange={(abrir) => !abrir && onCerrar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Agregar persona a {grupo.codigo}</DialogTitle>
          <DialogDescription>
            Para suplentes o personal sin unidad fija. Aparece como una fila más de la unidad en esta programación; su unidad fija no cambia.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="agregar-trabajador">Trabajador</Label>
          <TrabajadorCombobox id="agregar-trabajador" name="trabajador" trabajadores={opciones} value={elegido} onChange={setElegido} />
        </div>
        <DialogFooter className="dashboard-form-footer">
          <Button type="button" variant="outline" onClick={onCerrar}>Cancelar</Button>
          <Button type="button" disabled={!elegido} onClick={() => onAgregar(elegido)}>
            <UserPlus className="size-4" aria-hidden="true" /> Agregar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
