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
  jornadaDeHorario,
  type ErrorProgramacion,
  type TurnoNuevoProgramacion,
  type PeriodoProgramacion,
} from '@/lib/programacion-turnos'
import { HORARIOS_DIURNOS, HORARIOS_NOCTURNOS, obtenerEtiquetaHorario } from '@/lib/horarios-turno'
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
  LoaderCircle,
  Repeat,
  Save,
  Search,
  Undo2,
  UserPlus,
  X,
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
type EstadoCelda = 'guardado' | 'nuevo' | 'eliminar' | 'descanso' | 'otra'

const DIAS_SEMANA = ['DO', 'LU', 'MA', 'MI', 'JU', 'VI', 'SA']
const NOMBRES_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const diaSemana = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay()
const claveFila = (vehiculoId: string, trabajadorId: string) => `${vehiculoId}|${trabajadorId}`

function normalizar(texto: string) {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

const CLASES_CELDA: Record<EstadoCelda, string> = {
  guardado: 'bg-[#DDF3DE] text-[#1E6B23] border-[#B5DFB8]',
  nuevo: 'bg-[#C4ECC6] text-[#1E6B23] border-2 border-dashed border-[#2E7D32]',
  eliminar: 'bg-[#FDEEEF] text-[#C62828] border-2 border-dashed border-[#C62828] line-through',
  descanso: 'bg-[#ECEFFB] text-[#4453A6] border-[#D5DBF3]',
  otra: 'bg-muted text-muted-foreground border-border text-[9px] leading-tight',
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
  const [marcas, setMarcas] = useState<Map<string, Marca>>(() => new Map())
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
  const [isPending, startTransition] = useTransition()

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

  // ── Estado de una celda ──
  const estadoCelda = useCallback(
    (g: GrupoUnidad, fila: Fila, dia: string): { estado: EstadoCelda; editable: boolean; existentes: TurnoCelda[]; otras: TurnoCelda[] } => {
      const clave = claveCelda(g.vehiculoId, fila.trabajadorId, dia)
      const existentes = turnosPorCelda.get(clave) ?? []
      const marca = marcas.get(clave)
      const pasado = dia < hoyIso
      if (existentes.length > 0) {
        return { estado: marca === 'eliminar' ? 'eliminar' : 'guardado', editable: !pasado, existentes, otras: [] }
      }
      if (marca === 'crear') return { estado: 'nuevo', editable: !pasado, existentes, otras: [] }
      const otras = (turnosPorPersonaDia.get(`${fila.trabajadorId}|${dia}`) ?? []).filter((t) => t.vehiculoId !== g.vehiculoId)
      if (otras.length > 0) return { estado: 'otra', editable: false, existentes, otras }
      return { estado: 'descanso', editable: !pasado && g.disponible && fila.activo, existentes, otras }
    },
    [turnosPorCelda, turnosPorPersonaDia, marcas, hoyIso],
  )

  /** Pone una celda en "trabaja" (true) o "descansa" (false) sin pasar por un estado intermedio. */
  const fijarCelda = useCallback(
    (siguiente: Map<string, Marca>, g: GrupoUnidad, fila: Fila, dia: string, trabaja: boolean) => {
      const { editable, existentes } = estadoCelda(g, fila, dia)
      if (!editable) return
      const clave = claveCelda(g.vehiculoId, fila.trabajadorId, dia)
      if (existentes.length > 0) {
        if (trabaja) siguiente.delete(clave)
        else siguiente.set(clave, 'eliminar')
      } else if (trabaja && g.disponible && fila.activo) {
        siguiente.set(clave, 'crear')
      } else {
        siguiente.delete(clave)
      }
    },
    [estadoCelda],
  )

  const aplicar = useCallback(
    (cambios: (siguiente: Map<string, Marca>) => void) => {
      setMarcas((previas) => {
        const siguiente = new Map(previas)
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

  const esTrabajo = (estado: EstadoCelda) => estado === 'guardado' || estado === 'nuevo'

  const alPresionar = (e: PointerEvent, g: GrupoUnidad, fila: Fila, dia: string) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const { estado, editable } = estadoCelda(g, fila, dia)
    ignorarClic.current = true
    if (!editable) return
    e.preventDefault()
    const objetivo = !esTrabajo(estado)
    pintando.current = objetivo
    aplicar((s) => fijarCelda(s, g, fila, dia, objetivo))
  }
  const alEntrar = (g: GrupoUnidad, fila: Fila, dia: string) => {
    const objetivo = pintando.current
    if (objetivo === null) return
    aplicar((s) => fijarCelda(s, g, fila, dia, objetivo))
  }
  const alClic = (e: MouseEvent, g: GrupoUnidad, fila: Fila, dia: string) => {
    e.preventDefault()
    // El ratón ya actuó en pointerdown; este clic es el mismo gesto.
    if (ignorarClic.current) {
      ignorarClic.current = false
      return
    }
    const { estado, editable } = estadoCelda(g, fila, dia)
    if (!editable) return
    aplicar((s) => fijarCelda(s, g, fila, dia, !esTrabajo(estado)))
  }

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
      if (marcas.get(claveCelda(t.vehiculoId, t.asignadoId, t.fecha)) === 'eliminar') continue
      sumar(t.vehiculoId, t.fecha, t.tipoTurno)
    }
    for (const [clave, marca] of marcas) {
      if (marca !== 'crear') continue
      const [vehiculoId, trabajadorId, dia] = clave.split('|')
      const fila = filasPorGrupo.get(vehiculoId)?.find((f) => f.trabajadorId === trabajadorId)
      if (fila) sumar(vehiculoId, dia, jornadaDeHorario(horarioDe(vehiculoId, fila)))
    }
    return mapa
  }, [turnos, marcas, filasPorGrupo, horarioDe])

  // ── Resumen de cambios ──
  const resumen = useMemo(() => {
    let crear = 0
    let eliminar = 0
    for (const [clave, marca] of marcas) {
      if (marca === 'crear') crear++
      else eliminar += turnosPorCelda.get(clave)?.length ?? 0
    }
    return { crear, eliminar, total: crear + eliminar }
  }, [marcas, turnosPorCelda])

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
    for (const [clave, marca] of marcas) {
      const [vehiculoId] = clave.split('|')
      gruposConCambios.add(vehiculoId)
      if (marca === 'crear') {
        const g = grupos.find((x) => x.vehiculoId === vehiculoId)
        if (g && !(areaGrupo[g.vehiculoId] ?? g.areaSugeridaId)) sinArea.add(g.codigo)
      }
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
  }, [marcas, grupos, areaGrupo, ocupacion, dias, hoyIso])

  const descartar = () => {
    setMarcas(new Map())
    setErrores(new Map())
    setMensajeError(null)
    setPermitirCupoExtra(false)
  }

  const guardar = () => {
    const crear: TurnoNuevoProgramacion[] = []
    const eliminarIds: string[] = []
    for (const [clave, marca] of marcas) {
      const [vehiculoId, trabajadorId, fecha] = clave.split('|')
      if (marca === 'eliminar') {
        eliminarIds.push(...(turnosPorCelda.get(clave) ?? []).map((t) => t.id))
        continue
      }
      const g = grupos.find((x) => x.vehiculoId === vehiculoId)
      const fila = filasPorGrupo.get(vehiculoId)?.find((f) => f.trabajadorId === trabajadorId)
      if (!g || !fila) continue
      crear.push({ asignadoId: trabajadorId, vehiculoId, fecha, horario: horarioDe(vehiculoId, fila), areaId: areaDe(g) })
    }

    startTransition(async () => {
      let resultado: Awaited<ReturnType<typeof guardarProgramacion>>
      try {
        resultado = await guardarProgramacion({ crear, eliminarIds, permitirCupoExtra })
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
            <span className="flex items-center gap-1.5"><span className={`relative inline-flex h-6 w-8 items-center justify-center rounded border font-semibold ${CLASES_CELDA.guardado}`}>12<span className="absolute -top-1.5 -right-1 rounded-sm bg-[#F59E0B] px-0.5 text-[8px] leading-tight font-bold text-white">+2h</span></span> Con horas extra (se registran en Horas extra)</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Haz clic en un día para cambiar entre <strong>12</strong> y <strong>D</strong>, o mantén presionado y arrastra para marcar varios. Con{' '}
            <Repeat className="inline size-3.5" aria-hidden="true" /> aplicas una rotación (ej. 4 días trabaja, 2 descansa). Los días pasados no se pueden cambiar.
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
      <Card className="p-0">
        <div className="max-h-[calc(100dvh-220px)] overflow-auto rounded-[10px]">
          <table className="w-max border-separate border-spacing-0 text-sm select-none">
            <thead>
              <tr>
                <th scope="col" className="sticky top-0 left-0 z-30 min-w-[210px] border-b border-r border-border bg-card px-3 py-2 text-left text-xs font-semibold">Nombre</th>
                <th scope="col" className="sticky top-0 z-20 min-w-[120px] border-b border-border bg-card px-2 py-2 text-left text-xs font-semibold">Horario</th>
                {dias.map((dia) => {
                  const ds = diaSemana(dia)
                  const finDeSemana = ds === 0 || ds === 6
                  const esHoy = dia === hoyIso
                  return (
                    <th
                      key={dia}
                      scope="col"
                      title={`${NOMBRES_DIA[ds]} ${formatearIsoCorto(dia)}`}
                      className={`sticky top-0 z-20 w-10 min-w-10 border-b border-border px-0.5 py-1.5 text-center text-[10px] font-semibold leading-tight ${esHoy ? 'bg-primary text-primary-foreground' : finDeSemana ? 'bg-[#FDEEEF] text-[#C62828]' : 'bg-card text-muted-foreground'}`}
                    >
                      {DIAS_SEMANA[ds]}
                      <span className="block text-[13px] text-inherit">{Number(dia.slice(8))}</span>
                    </th>
                  )
                })}
                <th scope="col" className="sticky top-0 z-20 min-w-[52px] border-b border-l border-border bg-card px-2 py-2 text-center text-xs font-semibold" title="Días que trabaja en el periodo">Días</th>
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
                || turnos.some((t) => t.vehiculoId === g.vehiculoId && t.tipoTurno === 'NOCTURNO')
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
                              {fila.origen === 'agregado' && !dias.some((d) => marcas.has(claveCelda(g.vehiculoId, fila.trabajadorId, d))) && (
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
                          const { estado, editable, existentes, otras } = estadoCelda(g, fila, dia)
                          const clave = claveCelda(g.vehiculoId, fila.trabajadorId, dia)
                          const error = errores.get(clave)
                          const pasado = dia < hoyIso
                          if (esTrabajo(estado)) diasTrabajo++
                          const fechaTexto = `${NOMBRES_DIA[diaSemana(dia)]} ${formatearIsoCorto(dia)}`
                          const minutosExtra = horasExtra[`${fila.trabajadorId}|${dia}`] ?? 0
                          const textoExtra = minutosExtra > 0 ? ` · horas extra: ${formatearDuracion(minutosExtra)}` : ''
                          const detalle =
                            estado === 'guardado' ? `trabaja ${existentes.map((t) => `${obtenerEtiquetaHorario(t.horario)} · ${t.areaNombre}${t.esTurnoExtra ? ' · turno extra' : ''}${t.esCupoExtra ? ' · cupo extra' : ''}`).join(' y ')}`
                            : estado === 'nuevo' ? `trabaja ${obtenerEtiquetaHorario(horario)} (nuevo, sin guardar)`
                            : estado === 'eliminar' ? 'se quitará el turno al guardar'
                            : estado === 'otra' ? `tiene turno en la unidad ${otras.map((t) => `${t.vehiculoCodigo} (${obtenerEtiquetaHorario(t.horario)})`).join(', ')}`
                            : 'descansa'
                          const contenido =
                            estado === 'otra' ? otras[0].vehiculoCodigo
                            : estado === 'descanso' ? (pasado ? '·' : 'D')
                            : existentes.length > 1 ? '12+' : '12'
                          return (
                            <td key={dia} className={`border-b border-border p-0.5 ${diaSemana(dia) === 0 ? 'border-r border-r-border' : ''}`}>
                              <button
                                type="button"
                                data-dia={dia}
                                aria-pressed={esTrabajo(estado)}
                                aria-disabled={!editable}
                                aria-label={`${fila.nombre}, ${fechaTexto}: ${detalle}${textoExtra}${error ? `. Error: ${error}` : ''}`}
                                title={`${fechaTexto}: ${detalle}${textoExtra}${error ? `\n⚠ ${error}` : ''}`}
                                onPointerDown={(e) => alPresionar(e, g, fila, dia)}
                                onPointerEnter={() => alEntrar(g, fila, dia)}
                                onClick={(e) => alClic(e, g, fila, dia)}
                                className={`relative flex h-8 w-9 items-center justify-center rounded border text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${CLASES_CELDA[estado]} ${editable ? 'cursor-pointer hover:brightness-95' : 'cursor-not-allowed'} ${pasado ? 'opacity-45' : ''} ${error ? 'ring-2 ring-destructive ring-offset-1' : ''}`}
                              >
                                {contenido}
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
                        const color = (n: number) => (n > g.noPersonas ? 'text-destructive font-bold' : n === g.noPersonas ? 'text-[#2E7D32] font-semibold' : 'text-muted-foreground')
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
      </Card>

      {/* ── Barra de guardado ── */}
      {hayCambios && (
        <div className="sticky bottom-3 z-40 flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_12px_40px_#102d4a30] sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm">
            <strong>{resumen.crear}</strong> {resumen.crear === 1 ? 'turno nuevo' : 'turnos nuevos'} ·{' '}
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
            <li>Turnos nuevos: <strong>{resumen.crear}</strong></li>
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
                const trabaja = decidir(i)
                if (trabaja !== null) fijarCelda(s, grupo, fila, dia, trabaja)
              })
            })
            setPatronPara(null)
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
