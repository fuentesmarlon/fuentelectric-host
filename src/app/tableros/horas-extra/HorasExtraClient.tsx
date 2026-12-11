'use client'

import { startTransition, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useDashboardAction } from '@/components/dashboard/feedback'
import { PageHeading, SectionHeading, StatCard, EmptyState } from '@/components/dashboard/presentation'
import { SelectorPeriodo } from '@/components/dashboard/selector-periodo'
import { TrabajadorCombobox } from '../asistencias/TrabajadorCombobox'
import { crearHoraExtra, actualizarHoraExtra, eliminarHoraExtra } from './actions'
import type { PeriodoProgramacion } from '@/lib/programacion-turnos'
import {
  DIAS_VENTANA_HORAS_EXTRA,
  formatearDuracion,
  textoHorarioHoraExtra,
  validarVentanaHoraExtra,
} from '@/lib/horas-extra'
import { RANGO_HORARIO, obtenerEtiquetaHorario } from '@/lib/horarios-turno'
import { formatearIsoCorto } from '@/lib/form-validation'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/dashboard/ui'
import { Clock, List, LoaderCircle, Pencil, PlusCircle, Save, Search, Timer, Trash2, Users } from 'lucide-react'

export type HoraExtraFila = {
  id: string
  asignadoId: string | null
  asignadoNombre: string
  fecha: string
  minutos: number
  horaInicio: string | null
  vehiculoId: string | null
  vehiculoCodigo: string | null
  areaId: string | null
  areaNombre: string | null
  motivo: string
  registradoPor: string
}

type TrabajadorOpcion = { id: string; nombre: string; puesto: string | null; vehiculoId: string | null }
type VehiculoOpcion = { id: string; codigo: string; estado: string }
type AreaOpcion = { id: string; nombre: string; estado: string }
type TurnoDelPeriodo = { asignadoId: string; fecha: string; horario: string; vehiculoId: string | null; vehiculoCodigo: string | null; areaId: string | null }

const sumarDias = (iso: string, dias: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10)
const normalizar = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
const CLASE_SELECT = 'h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 outline-none disabled:opacity-60'

type Catalogos = {
  hoyIso: string
  trabajadores: TrabajadorOpcion[]
  vehiculos: VehiculoOpcion[]
  areas: AreaOpcion[]
  turnos: TurnoDelPeriodo[]
}

// ── Formulario (registrar y editar) ─────────────────────────────────────────

function DialogoHoraExtra({ registro, catalogos }: { registro?: HoraExtraFila; catalogos: Catalogos }) {
  const { hoyIso, trabajadores, vehiculos, areas, turnos } = catalogos
  const esEdicion = Boolean(registro)
  const [open, setOpen] = useState(false)
  const [error, action, isPending] = useDashboardAction(
    esEdicion ? actualizarHoraExtra : crearHoraExtra,
    esEdicion ? 'Horas extra actualizadas.' : 'Horas extra registradas.',
  )
  const wasPending = useRef(false)

  const inicial = () => ({
    asignadoId: registro?.asignadoId ?? '',
    fecha: registro?.fecha ?? hoyIso,
    horas: String(registro ? Math.floor(registro.minutos / 60) : 1),
    minutos: String(registro ? registro.minutos % 60 : 0),
    horaInicio: registro?.horaInicio ?? '',
    vehiculoId: registro?.vehiculoId ?? '',
    areaId: registro?.areaId ?? '',
    motivo: registro?.motivo ?? '',
  })
  const [v, setV] = useState(inicial)
  // Si el usuario ya eligió unidad o área a mano, no se cambian solas al cambiar persona o fecha
  const [tocado, setTocado] = useState({ vehiculo: esEdicion, area: esEdicion })

  useEffect(() => {
    if (wasPending.current && !isPending && !error) setOpen(false)
    wasPending.current = isPending
  }, [isPending, error])

  const cambiarApertura = (abrir: boolean) => {
    if (abrir) {
      setV(inicial())
      setTocado({ vehiculo: esEdicion, area: esEdicion })
    }
    setOpen(abrir)
  }

  const turnoDelDia = useMemo(
    () => turnos.find((t) => t.asignadoId === v.asignadoId && t.fecha === v.fecha) ?? null,
    [turnos, v.asignadoId, v.fecha],
  )

  /** Propone unidad y área: las del turno de ese día o, si no hay, su unidad fija. */
  const proponer = (asignadoId: string, fecha: string, actual: typeof v) => {
    const turno = turnos.find((t) => t.asignadoId === asignadoId && t.fecha === fecha)
    const fija = trabajadores.find((t) => t.id === asignadoId)?.vehiculoId ?? ''
    return {
      ...actual,
      asignadoId,
      fecha,
      vehiculoId: tocado.vehiculo ? actual.vehiculoId : (turno?.vehiculoId ?? fija ?? ''),
      areaId: tocado.area ? actual.areaId : (turno?.areaId ?? actual.areaId),
    }
  }

  const finTurno = turnoDelDia ? RANGO_HORARIO[turnoDelDia.horario]?.fin : undefined
  const horaFinTurno = finTurno !== undefined ? `${String(finTurno % 24).padStart(2, '0')}:00` : null
  const minutosTotales = Number(v.horas || 0) * 60 + Number(v.minutos || 0)

  // Unidades y áreas que se pueden elegir: las disponibles, más la que ya tenía el registro
  const vehiculosOpciones = vehiculos.filter((x) => x.estado === 'DISPONIBLE' || x.id === registro?.vehiculoId)
  const areasOpciones = areas.filter((x) => x.estado === 'Activo' || x.id === registro?.areaId)

  const enviar = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const datos = new FormData(e.currentTarget)
    startTransition(() => action(datos))
  }

  const idBase = registro ? `he-${registro.id}` : 'he-nuevo'

  return (
    <Dialog open={open} onOpenChange={cambiarApertura}>
      <DialogTrigger asChild>
        {esEdicion ? (
          <Button variant="ghost" size="icon" title="Editar horas extra" aria-label={`Editar horas extra de ${registro!.asignadoNombre}`}>
            <Pencil className="size-4" />
          </Button>
        ) : (
          <Button>
            <PlusCircle className="size-4" aria-hidden="true" /> Registrar horas extra
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{esEdicion ? 'Editar horas extra' : 'Registrar horas extra'}</DialogTitle>
          <DialogDescription>
            Tiempo adicional a su turno, por ejemplo un trabajo urgente al salir. El turno extra completo de 12 h se sigue registrando en Asignación de turnos.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={enviar} className="space-y-4">
          {registro && <input type="hidden" name="id" value={registro.id} />}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`${idBase}-trabajador`}>Trabajador</Label>
              <TrabajadorCombobox
                id={`${idBase}-trabajador`}
                name="asignadoId"
                trabajadores={trabajadores}
                value={v.asignadoId}
                onChange={(id) => setV((prev) => proponer(id, prev.fecha, prev))}
                required
                opcionActualNoActiva={registro?.asignadoId ? { id: registro.asignadoId, nombre: registro.asignadoNombre } : null}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idBase}-fecha`}>Fecha</Label>
              <Input
                id={`${idBase}-fecha`}
                name="fecha"
                type="date"
                value={v.fecha}
                min={sumarDias(hoyIso, -DIAS_VENTANA_HORAS_EXTRA)}
                max={sumarDias(hoyIso, DIAS_VENTANA_HORAS_EXTRA)}
                onChange={(e) => setV((prev) => proponer(prev.asignadoId, e.target.value, prev))}
                required
              />
            </div>

            <div className="space-y-1.5">
              <span className="text-sm font-medium" id={`${idBase}-duracion`}>Duración</span>
              <div className="flex gap-2" role="group" aria-labelledby={`${idBase}-duracion`}>
                <select name="horas" value={v.horas} onChange={(e) => setV((p) => ({ ...p, horas: e.target.value, minutos: e.target.value === '12' ? '0' : p.minutos }))} className={CLASE_SELECT} aria-label="Horas">
                  {Array.from({ length: 13 }, (_, h) => <option key={h} value={h}>{h} h</option>)}
                </select>
                <select name="minutos" value={v.minutos} onChange={(e) => setV((p) => ({ ...p, minutos: e.target.value }))} className={CLASE_SELECT} aria-label="Minutos" disabled={v.horas === '12'}>
                  {[0, 15, 30, 45].map((m) => <option key={m} value={m}>{m} min</option>)}
                </select>
                {v.horas === '12' && <input type="hidden" name="minutos" value="0" />}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idBase}-inicio`}>Hora de inicio <span className="font-normal text-muted-foreground">(opcional)</span></Label>
              <Input
                id={`${idBase}-inicio`}
                name="horaInicio"
                type="time"
                step={900}
                value={v.horaInicio}
                onChange={(e) => setV((p) => ({ ...p, horaInicio: e.target.value }))}
              />
              {horaFinTurno && v.horaInicio !== horaFinTurno && (
                <button type="button" className="text-xs font-medium text-primary underline-offset-2 hover:underline" onClick={() => setV((p) => ({ ...p, horaInicio: horaFinTurno }))}>
                  Empezar al terminar su turno ({horaFinTurno})
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-sm font-medium">Resultado</span>
              <p className="flex h-9 items-center rounded-md border border-dashed border-border px-3 text-sm">
                {minutosTotales > 0 ? formatearDuracion(minutosTotales) : '—'}
                {v.horaInicio && minutosTotales > 0 && <span className="ml-2 text-muted-foreground">· {textoHorarioHoraExtra(v.horaInicio, minutosTotales)}</span>}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idBase}-unidad`}>Unidad</Label>
              <select
                id={`${idBase}-unidad`}
                name="vehiculoId"
                value={v.vehiculoId}
                onChange={(e) => { setTocado((t) => ({ ...t, vehiculo: true })); setV((p) => ({ ...p, vehiculoId: e.target.value })) }}
                className={CLASE_SELECT}
              >
                <option value="">Sin unidad</option>
                {vehiculosOpciones.map((x) => <option key={x.id} value={x.id}>{x.codigo}</option>)}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idBase}-area`}>Área</Label>
              <select
                id={`${idBase}-area`}
                name="areaId"
                value={v.areaId}
                onChange={(e) => { setTocado((t) => ({ ...t, area: true })); setV((p) => ({ ...p, areaId: e.target.value })) }}
                className={CLASE_SELECT}
              >
                <option value="">Sin área</option>
                {areasOpciones.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`${idBase}-motivo`}>Motivo</Label>
              <textarea
                id={`${idBase}-motivo`}
                name="motivo"
                rows={2}
                maxLength={500}
                required
                value={v.motivo}
                onChange={(e) => setV((p) => ({ ...p, motivo: e.target.value }))}
                placeholder="Ej. Falla en línea de media tensión, reparación urgente"
                className="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              />
            </div>
          </div>

          {v.asignadoId && (
            <p className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              {turnoDelDia
                ? <>Turno de ese día: <strong className="text-foreground">{obtenerEtiquetaHorario(turnoDelDia.horario)}</strong>{turnoDelDia.vehiculoCodigo && <> en {turnoDelDia.vehiculoCodigo}</>}. Si indicas la hora de inicio, se revisa que no se cruce con el turno.</>
                : 'No tiene turno registrado ese día en el periodo que estás viendo (se puede registrar igual).'}
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>
          )}

          <DialogFooter className="dashboard-form-footer">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={isPending}>Cancelar</Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Save className="size-4" aria-hidden="true" />}
              {isPending ? 'Guardando…' : 'Guardar'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EliminarHoraExtra({ registro }: { registro: HoraExtraFila }) {
  const [open, setOpen] = useState(false)
  const [error, action, isPending] = useDashboardAction(eliminarHoraExtra, 'Horas extra eliminadas.')
  const wasPending = useRef(false)
  useEffect(() => {
    if (wasPending.current && !isPending && !error) setOpen(false)
    wasPending.current = isPending
  }, [isPending, error])

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="icon" title="Eliminar" aria-label={`Eliminar horas extra de ${registro.asignadoNombre}`} className="text-destructive hover:bg-destructive/10 hover:text-destructive">
          <Trash2 className="size-4" />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Eliminar estas horas extra?</AlertDialogTitle>
          <AlertDialogDescription>
            {formatearDuracion(registro.minutos)} de {registro.asignadoNombre} el {formatearIsoCorto(registro.fecha)}. Quedará registrado en el historial de auditoría.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancelar</AlertDialogCancel>
          <form action={action}>
            <input type="hidden" name="id" value={registro.id} />
            <Button type="submit" variant="destructive" disabled={isPending}>
              {isPending ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Trash2 className="size-4" aria-hidden="true" />}
              {isPending ? 'Eliminando…' : 'Sí, eliminar'}
            </Button>
          </form>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ── Pantalla ────────────────────────────────────────────────────────────────

export default function HorasExtraClient({
  periodo,
  totalDias,
  hoyIso,
  registros,
  trabajadores,
  vehiculos,
  areas,
  turnos,
}: {
  periodo: PeriodoProgramacion
  totalDias: number
  hoyIso: string
  registros: HoraExtraFila[]
  trabajadores: TrabajadorOpcion[]
  vehiculos: VehiculoOpcion[]
  areas: AreaOpcion[]
  turnos: TurnoDelPeriodo[]
}) {
  const [busqueda, setBusqueda] = useState('')
  const catalogos: Catalogos = { hoyIso, trabajadores, vehiculos, areas, turnos }

  const texto = normalizar(busqueda)
  const visibles = registros.filter(
    (r) => !texto || [r.asignadoNombre, r.vehiculoCodigo ?? '', r.areaNombre ?? '', r.motivo].some((c) => normalizar(c).includes(texto)),
  )

  const totalMinutos = visibles.reduce((s, r) => s + r.minutos, 0)
  const porTrabajador = (() => {
    const mapa = new Map<string, { nombre: string; registros: number; minutos: number; dias: Set<string> }>()
    for (const r of visibles) {
      const clave = r.asignadoId ?? r.asignadoNombre
      const item = mapa.get(clave) ?? { nombre: r.asignadoNombre, registros: 0, minutos: 0, dias: new Set<string>() }
      item.registros++
      item.minutos += r.minutos
      item.dias.add(r.fecha)
      mapa.set(clave, item)
    }
    return [...mapa.values()].sort((a, b) => b.minutos - a.minutos || a.nombre.localeCompare(b.nombre, 'es'))
  })()

  return (
    <div className="space-y-5">
      <PageHeading
        icon={Timer}
        title="Horas extra"
        description="Horas adicionales a un turno (1, 2, 3… hasta 12 h), por ejemplo por un trabajo urgente al salir. El turno extra completo sigue en Asignación de turnos."
        actions={<DialogoHoraExtra catalogos={catalogos} />}
      />

      <Card>
        <CardContent>
          <SelectorPeriodo periodo={periodo} totalDias={totalDias} idBase="he">
            <div className="w-full space-y-1.5 lg:w-80">
              <Label htmlFor="he-busqueda">Buscar</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id="he-busqueda" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Trabajador, unidad, área o motivo" className="pl-9" />
              </div>
            </div>
          </SelectorPeriodo>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard icon={Clock} label="Horas extra en el periodo" value={totalMinutos > 0 ? formatearDuracion(totalMinutos) : '0 h'} />
        <StatCard icon={List} label="Registros" value={visibles.length} />
        <StatCard icon={Users} label="Personas con horas extra" value={porTrabajador.length} />
      </div>

      <Card>
        <SectionHeading icon={List} title="Registros" description="Del más reciente al más antiguo. Se pueden editar o eliminar los de los últimos 31 días." />
        <CardContent>
          {visibles.length === 0 ? (
            <EmptyState
              title={registros.length === 0 ? 'Sin horas extra en este periodo' : 'No encontramos coincidencias'}
              description={registros.length === 0 ? 'Registra las horas adicionales con «Registrar horas extra» o elige otras fechas.' : 'Prueba con otro nombre, unidad o motivo.'}
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Trabajador</TableHead>
                    <TableHead>Unidad · Área</TableHead>
                    <TableHead>Duración</TableHead>
                    <TableHead>Horario</TableHead>
                    <TableHead>Motivo</TableHead>
                    <TableHead>Registrado por</TableHead>
                    <TableHead className="text-right">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibles.map((r) => {
                    const editable = validarVentanaHoraExtra(r.fecha, hoyIso) === null
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="whitespace-nowrap">{formatearIsoCorto(r.fecha)}</TableCell>
                        <TableCell className="font-medium">{r.asignadoNombre}</TableCell>
                        <TableCell className="text-sm">
                          {r.vehiculoCodigo ?? <span className="text-muted-foreground">Sin unidad</span>}
                          <span className="block text-xs text-muted-foreground">{r.areaNombre ?? 'Sin área'}</span>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="status-warning whitespace-nowrap">{formatearDuracion(r.minutos)}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{textoHorarioHoraExtra(r.horaInicio, r.minutos) || '—'}</TableCell>
                        <TableCell className="max-w-[300px] whitespace-normal text-sm" title={r.motivo}>{r.motivo}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{r.registradoPor}</TableCell>
                        <TableCell className="text-right">
                          {editable ? (
                            <div className="flex justify-end gap-1">
                              <DialogoHoraExtra registro={r} catalogos={catalogos} />
                              <EliminarHoraExtra registro={r} />
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground" title="Solo se modifican registros de los últimos 31 días">Cerrado</span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {porTrabajador.length > 0 && (
        <Card>
          <SectionHeading icon={Users} title="Total por trabajador" description="Suma de horas extra del periodo (para planilla). También aparece en los reportes de Historial." />
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Trabajador</TableHead>
                    <TableHead className="text-center">Días con horas extra</TableHead>
                    <TableHead className="text-center">Registros</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {porTrabajador.map((w) => (
                    <TableRow key={w.nombre}>
                      <TableCell className="font-medium">{w.nombre}</TableCell>
                      <TableCell className="text-center tabular-nums">{w.dias.size}</TableCell>
                      <TableCell className="text-center tabular-nums">{w.registros}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatearDuracion(w.minutos)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
