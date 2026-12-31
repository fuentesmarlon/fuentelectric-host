import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { Prisma } = require('@prisma/client')
const actionFiles = ['areas/actions.ts', 'vehiculos/actions.ts', 'usuarios/actions.tsx', 'asistencias/actions.ts', 'horas-extra/actions.ts']

// Execute the real actions with isolated auth/database dependencies. Never load .env
// or connect to the live database; unexpected calls fail the test immediately.
function harness({ user = { id: 'admin-test' }, role = 'ADMIN', models = {}, supabaseAdmin = null, supabaseAuth = {} } = {}) {
  const unavailable = new Proxy({}, { get: (_, key) => () => { throw new Error(`Unexpected database call: ${String(key)}`) } })
  const prisma = new Proxy({ usuario: { findUnique: async () => role ? { rol: role, nombre: 'Test admin' } : null }, ...models }, {
    get: (target, key) => key in target ? target[key] : unavailable,
  })
  const cache = new Map()
  const invalidated = []
  function load(file) {
    const path = resolve(file)
    if (cache.has(path)) return cache.get(path)
    const exports = {}
    cache.set(path, exports)
    const code = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: path,
    }).outputText
    runInNewContext(code, {
      exports, Buffer, Uint8Array, console: { error() {} },
      require: name => {
        if (name === '@/lib/prisma') return { prisma }
        if (name === '@/utils/supabase/server') return { createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }), ...supabaseAuth } }) }
        // redirect() de Next corta la ejecución lanzando un error; aquí se lanza uno con la dirección
        if (name === 'next/navigation') return { redirect: url => { throw Object.assign(new Error('REDIRECT'), { url }) } }
        if (name === 'next/cache') return { revalidatePath: path => invalidated.push(path) }
        if (name === '@/utils/supabase/admin') return { createAdminClient: () => { if (!supabaseAdmin) throw new Error('Unexpected Supabase admin call'); return supabaseAdmin } }
        if (name.startsWith('@/') || name.startsWith('./') || name.startsWith('../')) {
          const base = name.startsWith('@/') ? resolve('src', name.slice(2)) : resolve(dirname(path), name)
          const candidatos = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]
          return load(candidatos.find((c) => existsSync(c)) ?? candidatos[0])
        }
        return require(name)
      },
    }, { filename: path })
    return exports
  }
  return { load, invalidated }
}

function form(values) {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) data.set(key, value)
  return data
}

const validShift = { id: 'shift-test', asignadoId: 'worker-test', fecha: '2026-08-06', tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', areaId: 'area-test', vehiculoId: 'vehicle-test' }
const requestError = code => new Prisma.PrismaClientKnownRequestError('Test error', { code, clientVersion: Prisma.prismaVersion.client })

test('Every mutation rejects anonymous, non-admin and missing database users', async () => {
  for (const options of [{ user: null }, { role: 'TRABAJADOR' }, { role: null }]) {
    const { load } = harness(options)
    for (const file of actionFiles) {
      for (const action of Object.values(load(`src/app/tableros/${file}`))) {
        assert.match(await action(null, form({})), /No estás autenticado|No tienes permisos/)
      }
    }
  }
})

test('Invalid shift enums and impossible dates never reach database mutations', async () => {
  const { load } = harness()
  const { crearAsistencia, actualizarAsistencia } = load('src/app/tableros/asistencias/actions.ts')
  for (const action of [crearAsistencia, actualizarAsistencia]) {
    for (const field of ['tipoTurno', 'horario']) {
      assert.match(await action(null, form({ ...validShift, [field]: 'INVALID' })), /válidos/)
    }
    for (const fecha of ['2026-02-30', 'not-a-date', '2026-13-01']) {
      assert.match(await action(null, form({ ...validShift, fecha })), /fecha no es válida/)
    }
  }
})

test('Vehicle capacity, vehicle type, worker schedule and file inputs are validated', async () => {
  const { load } = harness()
  const { crearVehiculo, actualizarVehiculo } = load('src/app/tableros/vehiculos/actions.ts')
  for (const noPersonas of ['', '0', '-1', '2.5', '3abc']) {
    assert.match(await crearVehiculo(null, form({ codigo: 'TEST', tipo: 'CARRO', noPersonas })), /inválido/)
    assert.match(await actualizarVehiculo(null, form({ id: 'v-1', codigo: 'TEST', tipo: 'CARRO', noPersonas })), /inválido/)
  }
  assert.match(await crearVehiculo(null, form({ codigo: 'TEST', tipo: 'INVALID', noPersonas: '3' })), /inválido/)
  assert.match(await actualizarVehiculo(null, form({ id: 'v-1', codigo: 'TEST', tipo: 'CARRO', noPersonas: '3', estado: 'ESTADO_INVALIDO' })), /estado válido/)
  const workers = load('src/app/tableros/usuarios/actions.tsx')
  for (const action of [workers.crearTrabajador, workers.actualizarTrabajador]) {
    assert.match(await action(null, form({ id: 'worker-test', nombre: 'Test', horarioEstablecido: 'INVALID' })), /horario/)
  }
  const areas = load('src/app/tableros/areas/actions.ts')
  assert.match(await areas.crearArea(null, form({ nombre: new Blob(['text']) })), /obligatorio/)
  assert.match(await areas.actualizarArea(null, form({ id: 'a-1', nombre: 'Zona Sur', estado: 'INVALID' })), /estado válido/)
})

test('Prisma duplicate and missing-record errors remain actionable', async () => {
  const fail = code => async () => { throw requestError(code) }
  const { load } = harness({ models: {
    area: { create: fail('P2002'), update: fail('P2025') },
    vehiculo: { create: fail('P2002'), update: fail('P2025') },
    trabajador: { update: fail('P2025') },
  } })
  const areas = load('src/app/tableros/areas/actions.ts')
  const vehicles = load('src/app/tableros/vehiculos/actions.ts')
  assert.match(await areas.crearArea(null, form({ nombre: 'Test' })), /ya está registrada/)
  assert.match(await vehicles.crearVehiculo(null, form({ codigo: 'TEST', tipo: 'CARRO', noPersonas: '3' })), /Ya existe/)
  for (const action of [areas.eliminarArea, vehicles.eliminarVehiculo, load('src/app/tableros/usuarios/actions.tsx').eliminarTrabajador]) {
    assert.match(await action(null, form({ id: 'missing' })), /ya fue eliminad/)
  }

  // Soft delete sets workers/areas to Inactivo and vehicles to DADO_DE_BAJA instead of hard deleting
  const workerUpdates = []
  const areaUpdates = []
  const vehicleUpdates = []
  const workerUnlinks = []
  const { load: loadSoft } = harness({ models: {
    trabajador: {
      update: async args => workerUpdates.push(args),
      updateMany: async args => workerUnlinks.push(args),
    },
    area: { update: async args => areaUpdates.push(args) },
    vehiculo: { update: async args => vehicleUpdates.push(args) },
  } })
  assert.equal(await loadSoft('src/app/tableros/usuarios/actions.tsx').eliminarTrabajador(null, form({ id: 'w-1' })), null)
  assert.equal(workerUpdates.length, 1)
  assert.equal(workerUpdates[0].where.id, 'w-1')
  assert.equal(workerUpdates[0].data.disponibilidad, 'Inactivo')
  assert.equal(workerUpdates[0].data.vehiculoId, null)

  assert.equal(await loadSoft('src/app/tableros/areas/actions.ts').eliminarArea(null, form({ id: 'a-1' })), null)
  assert.equal(areaUpdates.length, 1)
  assert.equal(areaUpdates[0].where.id, 'a-1')
  assert.equal(areaUpdates[0].data.estado, 'Inactivo')

  assert.equal(await loadSoft('src/app/tableros/vehiculos/actions.ts').eliminarVehiculo(null, form({ id: 'v-1' })), null)
  assert.equal(vehicleUpdates.length, 1)
  assert.equal(vehicleUpdates[0].where.id, 'v-1')
  assert.equal(vehicleUpdates[0].data.estado, 'DADO_DE_BAJA')
  assert.equal(workerUnlinks.length, 1)
  assert.equal(workerUnlinks[0].where.vehiculoId, 'v-1')
  assert.equal(workerUnlinks[0].data.vehiculoId, null)
})

test('Unexpected thrown values return a safe error without a secondary exception', async () => {
  for (const error of [null, 'failure', new Error('Database unavailable')]) {
    const { load } = harness({ models: { area: { create: async () => { throw error } } } })
    assert.match(await load('src/app/tableros/areas/actions.ts').crearArea(null, form({ nombre: 'Test' })), /error inesperado/)
  }
})

test('A valid attendance still writes its audit snapshot in the same transaction', async () => {
  const writes = []
  const { load, invalidated } = harness({ models: {
    vehiculo: { findUnique: async () => ({ codigo: 'TEST', noPersonas: 3 }) },
    trabajador: { findUnique: async () => ({ nombre: 'Test worker' }) },
    area: { findUnique: async () => ({ nombre: 'Test area' }) },
    turnoDiario: { findMany: async () => [] },
    $transaction: async callback => callback({
      $executeRaw: async () => 0,
      turnoDiario: { findMany: async () => [], create: async ({ data }) => writes.push(['shift', data]) },
      snapshotTurno: { create: async ({ data }) => writes.push(['audit', data]) },
    }),
  } })
  assert.equal(await load('src/app/tableros/asistencias/actions.ts').crearAsistencia(null, form(validShift)), null)
  assert.equal(writes.length, 2)
  assert.equal(writes[0][1].fecha.toISOString(), '2026-08-06T12:00:00.000Z')
  assert.equal(writes[1][1].accion, 'CREACION')
  assert.equal(writes[1][1].usuarioResponsable, 'Test admin')
  assert.deepEqual(invalidated, ['/tableros', '/tableros/asistencias', '/tableros/historial'])
})

test('Vehicle shifts may overlap, worker extra night shift, and extra passenger capacity work accurately', async () => {
  const created = []
  let existingShifts = []

  const { load } = harness({
    models: {
      vehiculo: { findUnique: async () => ({ id: 'vehicle-test', codigo: 'A-101', noPersonas: 3, estado: 'DISPONIBLE' }) },
      trabajador: { findUnique: async () => ({ id: 'worker-test', nombre: 'Pedro Liniero', disponibilidad: 'Activo' }) },
      area: { findUnique: async () => ({ id: 'area-test', nombre: 'Zona Norte', estado: 'Activo' }) },
      turnoDiario: { findMany: async () => existingShifts },
      $transaction: async callback => callback({
        $executeRaw: async () => 0,
        turnoDiario: { findMany: async () => existingShifts, create: async ({ data }) => created.push(data) },
        snapshotTurno: { create: async () => {} },
      }),
    },
  })

  const { crearAsistencia } = load('src/app/tableros/asistencias/actions.ts')

  // 1. Vehicle full (3/3) in DIURNO_08_20: the unit may overlap shifts on purpose,
  // so the night crew can start at 18:00, 19:00 or 20:00 even if the day crew leaves at 20:00.
  existingShifts = [
    { id: 's1', asignadoId: 'other-1', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_08_20', esTurnoExtra: false },
    { id: 's2', asignadoId: 'other-2', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_08_20', esTurnoExtra: false },
    { id: 's3', asignadoId: 'other-3', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_08_20', esTurnoExtra: false },
  ]

  for (const horario of ['NOCTURNO_18_06', 'NOCTURNO_19_07', 'NOCTURNO_20_08']) {
    assert.equal(await crearAsistencia(null, form({ ...validShift, tipoTurno: 'NOCTURNO', horario })), null)
  }

  // 2. Vehicle in DIURNO_09_21: any night schedule is accepted too
  existingShifts = [
    { id: 's1', asignadoId: 'other-1', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_09_21', esTurnoExtra: false },
  ]
  assert.equal(
    await crearAsistencia(null, form({ ...validShift, tipoTurno: 'NOCTURNO', horario: 'NOCTURNO_20_08' })),
    null,
  )

  // 3. Same worker on same day:
  // - Rejected in same zone (DIURNO + DIURNO)
  // - Rejected in NOCTURNO without esTurnoExtra
  // - Allowed in NOCTURNO when esTurnoExtra='on' and schedule doesn't overlap
  existingShifts = [
    { id: 's1', asignadoId: 'worker-test', vehiculoId: 'other-veh', tipoTurno: 'DIURNO', horario: 'DIURNO_06_18', esTurnoExtra: false },
  ]
  assert.match(
    await crearAsistencia(null, form({ ...validShift, tipoTurno: 'DIURNO', horario: 'DIURNO_06_18', esTurnoExtra: 'on' })),
    /ya tiene un turno diurno/,
  )
  assert.match(
    await crearAsistencia(null, form({ ...validShift, tipoTurno: 'NOCTURNO', horario: 'NOCTURNO_19_07' })),
    /turno extra/i,
  )
  assert.equal(
    await crearAsistencia(null, form({ ...validShift, tipoTurno: 'NOCTURNO', horario: 'NOCTURNO_19_07', esTurnoExtra: 'on' })),
    null,
  )

  // 4. Extra passenger capacity (+3 workers in same shift):
  // - Rejected when 3/3 in DIURNO without esCupoExtra
  // - Allowed when esCupoExtra='on'
  existingShifts = [
    { id: 's1', asignadoId: 'other-1', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', esTurnoExtra: false },
    { id: 's2', asignadoId: 'other-2', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', esTurnoExtra: false },
    { id: 's3', asignadoId: 'other-3', vehiculoId: 'vehicle-test', tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', esTurnoExtra: false },
  ]
  assert.match(
    await crearAsistencia(null, form({ ...validShift, tipoTurno: 'DIURNO', horario: 'DIURNO_07_19' })),
    /Cupo extra/,
  )
  assert.equal(
    await crearAsistencia(null, form({ ...validShift, tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', esCupoExtra: 'on' })),
    null,
  )
  assert.equal(created.at(-1).esCupoExtra, true)
})

test('PDF and Excel responses contain valid binary files, corporate schedule matrix and preserve access restrictions', async () => {
  const sampleShifts = [
    {
      id: 't1',
      fecha: new Date('2026-10-16T12:00:00.000Z'),
      tipoTurno: 'DIURNO',
      horario: 'DIURNO_07_19',
      esTurnoExtra: false,
      esCupoExtra: false,
      registradoPor: 'Pablo',
      comentario: 'Cuadrilla regular',
      asignadoNombre: 'Carlos Sierra',
      vehiculoCodigo: 'A-111',
      areaNombre: 'Escuintla',
      asignado: { nombre: 'Carlos Sierra', puesto: 'Liniero' },
      vehiculo: { codigo: 'A-111' },
      area: { nombre: 'Escuintla' },
    },
    {
      id: 't2',
      fecha: new Date('2026-10-16T12:00:00.000Z'),
      tipoTurno: 'NOCTURNO',
      horario: 'NOCTURNO_19_07',
      esTurnoExtra: true,
      esCupoExtra: false,
      registradoPor: 'Pablo',
      comentario: 'Cobertura nocturna extra',
      asignadoNombre: 'Carlos Sierra',
      vehiculoCodigo: 'A-111',
      areaNombre: 'Escuintla',
      asignado: { nombre: 'Carlos Sierra', puesto: 'Liniero' },
      vehiculo: { codigo: 'A-111' },
      area: { nombre: 'Escuintla' },
    },
    {
      id: 't3',
      fecha: new Date('2026-10-17T12:00:00.000Z'),
      tipoTurno: 'NOCTURNO',
      horario: 'NOCTURNO_20_08',
      esTurnoExtra: false,
      esCupoExtra: true,
      registradoPor: 'Pablo',
      comentario: '',
      asignadoNombre: 'Yeyson Perez',
      vehiculoCodigo: 'A-113',
      areaNombre: 'Escuintla Canasta',
      asignado: { nombre: 'Yeyson Perez', puesto: 'Piloto' },
      vehiculo: { codigo: 'A-113' },
      area: { nombre: 'Escuintla Canasta' },
    },
  ]

  const sampleSnapshots = [
    {
      id: 'snap-1',
      fechaGuardado: new Date('2026-10-16T14:30:00.000Z'),
      nombreTrabajador: 'Carlos Sierra',
      areaTrabajo: 'Escuintla',
      vehiculoPlaca: 'A-111',
      tipoTurno: 'NOCTURNO',
      hora: 'NOCTURNO_19_07',
      esTurnoExtra: true,
      comentario: 'Cobertura nocturna extra',
      usuarioResponsable: 'Pablo',
      accion: 'CREACION',
    },
  ]

  for (const format of ['pdf', 'excel']) {
    const file = `src/app/api/historial/${format}/route.ts`
    for (const [options, status] of [[{ user: null }, 401], [{ role: 'TRABAJADOR' }, 403]]) {
      assert.equal((await harness(options).load(file).GET()).status, status)
    }

    // 1. Empty dataset works cleanly
    const emptyRes = await harness({
      models: {
        snapshotTurno: { findMany: async () => [] },
        turnoDiario: { findMany: async () => [] },
      },
    }).load(file).GET()
    assert.equal(emptyRes.status, 200)

    // 2. Full operational fortnight report works with matrix + extras + audit
    const fullReq = { url: 'http://localhost/api/historial?desde=2026-10-16&hasta=2026-10-31&tipo=completo' }
    const response = await harness({
      models: {
        snapshotTurno: { findMany: async () => sampleSnapshots },
        turnoDiario: { findMany: async () => sampleShifts },
      },
    }).load(file).GET(fullReq)
    assert.equal(response.status, 200)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (format === 'pdf') {
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
      assert.ok(bytes.length > 2000)
    } else {
      const ExcelJS = require('exceljs')
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(bytes)
      assert.ok(workbook.getWorksheet('Programación de Turnos'))
      assert.ok(workbook.getWorksheet('Turnos Extras y Consolidado'))
      assert.ok(workbook.getWorksheet('Detalle de Turnos'))
      const histSheet = workbook.getWorksheet('Historial')
      assert.ok(histSheet)
      assert.equal(histSheet.getCell('A6').value, 'Fecha de Registro')

      const progSheet = workbook.getWorksheet('Programación de Turnos')
      assert.equal(progSheet.getCell('A7').value, 'UNIDAD')
      assert.equal(progSheet.getCell('B7').value, 'TRABAJADOR')
      // Row 9 is unit group A-111, Row 10 is Carlos Sierra with 24H on 16/10 (col E) and D on 17/10 (col F)
      assert.equal(progSheet.getCell('B10').value, 'Carlos Sierra')
      assert.equal(progSheet.getCell('E10').value, '24H')
      assert.equal(progSheet.getCell('F10').value, 'D')
    }
  }
})

test('Las sesiones de administrador caducan a las 4 horas en acciones y API', async () => {
  const hace = minutos => new Date(Date.now() - minutos * 60 * 1000).toISOString()

  const vigente = harness({ user: { id: 'admin-test', last_sign_in_at: hace(230) } }).load('src/lib/auth.ts')
  assert.equal((await vigente.verificarAdmin()).ok, true)
  assert.equal((await vigente.verificarAdminApi()).ok, true)

  const vencida = harness({ user: { id: 'admin-test', last_sign_in_at: hace(241) } }).load('src/lib/auth.ts')
  const accion = await vencida.verificarAdmin()
  assert.equal(accion.ok, false)
  assert.match(accion.error, /expirado/)
  const api = await vencida.verificarAdminApi()
  assert.equal(api.ok, false)
  assert.equal(api.respuesta.status, 401)

  // El superadministrador tiene las mismas 4 horas; un trabajador sigue dentro de sus 30 días
  const { sesionExpirada, duracionSesionSeg } = vigente
  assert.equal(sesionExpirada(hace(241), 'SUPERADMIN'), true)
  assert.equal(sesionExpirada(hace(239), 'SUPERADMIN'), false)
  assert.equal(duracionSesionSeg('ADMIN'), 14400)
  assert.equal(sesionExpirada(hace(241), 'TRABAJADOR'), false)
  assert.equal(sesionExpirada(hace(31 * 24 * 60), 'TRABAJADOR'), true)
})

test('El superadministrador puede todo lo del admin; solo él administra cuentas', async () => {
  const superadmin = harness({ role: 'SUPERADMIN' }).load('src/lib/auth.ts')
  assert.equal((await superadmin.verificarAdmin()).ok, true)
  assert.equal((await superadmin.verificarSuperadmin()).ok, true)

  const admin = harness({ role: 'ADMIN' }).load('src/lib/auth.ts')
  assert.equal((await admin.verificarAdmin()).ok, true)
  assert.match((await admin.verificarSuperadmin()).error, /No tienes permisos/)

  // Las acciones de cuentas rechazan a anónimos, trabajadores y administradores sin tocar nada
  for (const options of [{ user: null }, { role: 'TRABAJADOR' }, { role: 'ADMIN' }, { role: null }]) {
    const cuentas = harness(options).load('src/app/tableros/cuentas/actions.ts')
    for (const accion of Object.values(cuentas)) {
      assert.match(await accion(null, form({ id: 'x', nombre: 'A', email: 'a@b.co', rol: 'TRABAJADOR' })), /No estás autenticado|No tienes permisos/)
    }
  }

  // Un superadministrador también pasa por las acciones normales del panel
  const { load } = harness({ role: 'SUPERADMIN', models: { area: { create: async () => ({}) } } })
  assert.equal(await load('src/app/tableros/areas/actions.ts').crearArea(null, form({ nombre: 'Zona Norte' })), null)
})

test('Cuentas: crear, editar y eliminar mantienen Supabase Auth y Usuario sincronizados', async () => {
  const llamadas = []
  // Base simulada: el superadmin actual (admin-test), un admin y un trabajador
  const filas = new Map([
    ['admin-test', { id: 'admin-test', nombre: 'Super', email: 'super@fte.com', rol: 'SUPERADMIN' }],
    ['adm-1', { id: 'adm-1', nombre: 'Admin', email: 'admin@fte.com', rol: 'ADMIN' }],
    ['trab-1', { id: 'trab-1', nombre: 'Trabajador', email: 'trab@fte.com', rol: 'TRABAJADOR' }],
  ])
  const usuario = {
    findUnique: async ({ where }) => [...filas.values()].find(u => (where.id && u.id === where.id) || (where.email && u.email === where.email)) ?? null,
    count: async ({ where }) => [...filas.values()].filter(u => u.rol === where.rol).length,
    create: async ({ data }) => { if (data.email === 'falla@fte.com') throw new Error('fallo de base'); llamadas.push(['create', data]); filas.set(data.id, data); return data },
    update: async ({ where, data }) => { llamadas.push(['update', where.id, data]); return data },
    delete: async ({ where }) => { llamadas.push(['delete', where.id]); filas.delete(where.id); return {} },
  }
  const supabaseAdmin = { auth: { admin: {
    createUser: async (datos) => { llamadas.push(['auth.create', datos.email, Boolean(datos.password)]); return { data: { user: { id: 'nuevo-' + datos.email } }, error: null } },
    updateUserById: async (id, cambios) => { llamadas.push(['auth.update', id, Object.keys(cambios).sort().join(',')]); return { data: {}, error: null } },
    deleteUser: async (id) => { llamadas.push(['auth.delete', id]); return { data: {}, error: null } },
    listUsers: async () => ({ data: { users: [] }, error: null }),
  } } }
  const { load, invalidated } = harness({ role: 'SUPERADMIN', models: { usuario }, supabaseAdmin })
  const { crearCuenta, editarCuenta, eliminarCuenta } = load('src/app/tableros/cuentas/actions.ts')

  // Validaciones antes de tocar nada
  assert.match(await crearCuenta(null, form({ nombre: 'X', email: 'no-es-correo', rol: 'TRABAJADOR' })), /correo electrónico válido/)
  assert.match(await crearCuenta(null, form({ nombre: 'X', email: 'x@fte.com', rol: 'JEFE' })), /rol válido/)
  assert.match(await crearCuenta(null, form({ nombre: 'X', email: 'x@fte.com', rol: 'ADMIN' })), /necesitan una contraseña/)
  assert.match(await crearCuenta(null, form({ nombre: 'X', email: 'x@fte.com', rol: 'ADMIN', contrasena: 'corta' })), /al menos 8/)
  assert.match(await crearCuenta(null, form({ nombre: 'X', email: 'TRAB@fte.com', rol: 'TRABAJADOR' })), /Ya existe una cuenta/)
  assert.equal(llamadas.length, 0)

  // Crear: trabajador sin contraseña y admin con contraseña; el correo se guarda en minúsculas
  assert.equal(await crearCuenta(null, form({ nombre: '  Ana   López ', email: 'Ana@FTE.com', rol: 'TRABAJADOR' })), null)
  assert.equal(await crearCuenta(null, form({ nombre: 'Luis', email: 'luis@fte.com', rol: 'ADMIN', contrasena: 'segura123', pedirCambio: 'on' })), null)
  // «Pedir cambio» solo aplica a cuentas con contraseña: en un trabajador se ignora
  assert.equal(await crearCuenta(null, form({ nombre: 'Eva', email: 'eva@fte.com', rol: 'TRABAJADOR', pedirCambio: 'on' })), null)
  assert.equal(JSON.stringify(llamadas.slice(0, 6)), JSON.stringify([
    ['auth.create', 'ana@fte.com', false],
    ['create', { id: 'nuevo-ana@fte.com', nombre: 'Ana López', email: 'ana@fte.com', rol: 'TRABAJADOR', debeCambiarContrasena: false }],
    ['auth.create', 'luis@fte.com', true],
    ['create', { id: 'nuevo-luis@fte.com', nombre: 'Luis', email: 'luis@fte.com', rol: 'ADMIN', debeCambiarContrasena: true }],
    ['auth.create', 'eva@fte.com', false],
    ['create', { id: 'nuevo-eva@fte.com', nombre: 'Eva', email: 'eva@fte.com', rol: 'TRABAJADOR', debeCambiarContrasena: false }],
  ]))
  assert.ok(invalidated.includes('/tableros/cuentas'))

  // Si falla la tabla Usuario, se borra la cuenta recién creada en Supabase Auth
  llamadas.length = 0
  assert.match(await crearCuenta(null, form({ nombre: 'F', email: 'falla@fte.com', rol: 'TRABAJADOR' })), /error inesperado/)
  assert.equal(JSON.stringify(llamadas), JSON.stringify([['auth.create', 'falla@fte.com', false], ['auth.delete', 'nuevo-falla@fte.com']]))

  // Editar: reglas para no quedarse sin acceso
  llamadas.length = 0
  assert.match(await editarCuenta(null, form({ id: 'admin-test', nombre: 'Super', email: 'super@fte.com', rol: 'ADMIN' })), /propio rol/)
  assert.match(await editarCuenta(null, form({ id: 'trab-1', nombre: 'T', email: 'trab@fte.com', rol: 'ADMIN' })), /asigna también una contraseña/)
  assert.match(await editarCuenta(null, form({ id: 'trab-1', nombre: 'T', email: 'admin@fte.com', rol: 'TRABAJADOR' })), /Ya existe otra cuenta/)
  assert.match(await editarCuenta(null, form({ id: 'no-existe', nombre: 'T', email: 't@fte.com', rol: 'TRABAJADOR' })), /ya no existe/)
  assert.equal(llamadas.length, 0)

  // Ascender a admin con contraseña y cambiar el correo: primero Auth, luego Usuario
  assert.equal(await editarCuenta(null, form({ id: 'trab-1', nombre: 'Trabajador', email: 'nuevo@fte.com', rol: 'ADMIN', contrasena: 'segura123' })), null)
  assert.equal(JSON.stringify(llamadas), JSON.stringify([
    ['auth.update', 'trab-1', 'email,email_confirm,password'],
    ['update', 'trab-1', { nombre: 'Trabajador', email: 'nuevo@fte.com', rol: 'ADMIN', debeCambiarContrasena: false }],
  ]))
  // Cambiar solo el nombre no llama a Supabase Auth
  llamadas.length = 0
  assert.equal(await editarCuenta(null, form({ id: 'adm-1', nombre: 'Admin Dos', email: 'admin@fte.com', rol: 'ADMIN' })), null)
  assert.equal(llamadas[0][0], 'update')

  // Restablecer: con solo marcar la casilla (sin contraseña nueva) queda el cambio pendiente,
  // y tampoco se llama a Supabase Auth: la persona puede entrar con código y elegir la nueva
  llamadas.length = 0
  assert.equal(await editarCuenta(null, form({ id: 'adm-1', nombre: 'Admin Dos', email: 'admin@fte.com', rol: 'ADMIN', pedirCambio: 'on' })), null)
  assert.equal(JSON.stringify(llamadas), JSON.stringify([
    ['update', 'adm-1', { nombre: 'Admin Dos', email: 'admin@fte.com', rol: 'ADMIN', debeCambiarContrasena: true }],
  ]))

  // Eliminar: nunca a uno mismo; con otro superadmin, sí se puede eliminar al segundo
  llamadas.length = 0
  assert.match(await eliminarCuenta(null, form({ id: 'admin-test' })), /propia cuenta/)
  filas.set('super-2', { id: 'super-2', nombre: 'Otro', email: 'otro@fte.com', rol: 'SUPERADMIN' })
  assert.equal(await eliminarCuenta(null, form({ id: 'super-2' })), null)
  assert.equal(JSON.stringify(llamadas), JSON.stringify([['auth.delete', 'super-2'], ['delete', 'super-2']]))
  assert.match(await eliminarCuenta(null, form({ id: 'super-2' })), /ya fue eliminada/)
})

test('Cambio de contraseña pendiente: bloquea el panel hasta que la persona elige una nueva', async () => {
  const pendiente = { findUnique: async () => ({ rol: 'ADMIN', nombre: 'Luis', debeCambiarContrasena: true }) }

  // Mientras esté pendiente, ni acciones ni API del panel funcionan
  const auth = harness({ models: { usuario: pendiente } }).load('src/lib/auth.ts')
  assert.match((await auth.verificarAdmin()).error, /cambiar tu contraseña/)
  assert.equal((await auth.verificarAdminApi()).respuesta.status, 403)
  const area = harness({ models: { usuario: pendiente, area: { create: async () => { throw new Error('no debería crear') } } } })
  assert.match(await area.load('src/app/tableros/areas/actions.ts').crearArea(null, form({ nombre: 'Zona' })), /cambiar tu contraseña/)

  // La pantalla de cambio: valida, cambia la contraseña con la sesión de la persona y quita el pendiente
  const llamadas = []
  let respuestaSupabase = { error: null }
  const usuario = {
    ...pendiente,
    update: async ({ where, data }) => { llamadas.push(['update', where.id, data]); return data },
  }
  const supabaseAuth = { updateUser: async (cambios) => { llamadas.push(['auth.updateUser', cambios.password]); return respuestaSupabase } }
  const { cambiarContrasena } = harness({ models: { usuario }, supabaseAuth }).load('src/app/cambiar-contrasena/actions.ts')
  const redireccion = async (promesa) => { try { await promesa; return null } catch (e) { return e.url } }

  assert.match(await cambiarContrasena(null, form({ nueva: 'corta', confirmacion: 'corta' })), /al menos 8/)
  assert.match(await cambiarContrasena(null, form({ nueva: 'segura123', confirmacion: 'segura124' })), /no coinciden/)
  assert.equal(llamadas.length, 0)

  respuestaSupabase = { error: { code: 'same_password', message: 'same' } }
  assert.match(await cambiarContrasena(null, form({ nueva: 'segura123', confirmacion: 'segura123' })), /distinta/)
  assert.equal(llamadas.some(([tipo]) => tipo === 'update'), false) // si Supabase falla, sigue pendiente

  llamadas.length = 0
  respuestaSupabase = { error: null }
  assert.equal(await redireccion(cambiarContrasena(null, form({ nueva: 'MiClave2026', confirmacion: 'MiClave2026' }))), '/tableros')
  assert.equal(JSON.stringify(llamadas), JSON.stringify([
    ['auth.updateUser', 'MiClave2026'],
    ['update', 'admin-test', { debeCambiarContrasena: false }],
  ]))

  // Sin cambio pendiente la acción no toca nada y regresa al panel
  llamadas.length = 0
  const sinPendiente = harness({ supabaseAuth }).load('src/app/cambiar-contrasena/actions.ts')
  assert.equal(await redireccion(sinPendiente.cambiarContrasena(null, form({ nueva: 'MiClave2026', confirmacion: 'MiClave2026' }))), '/tableros')
  assert.equal(llamadas.length, 0)
  // Sin sesión, al login
  const anonimo = harness({ user: null }).load('src/app/cambiar-contrasena/actions.ts')
  assert.equal(await redireccion(anonimo.cambiarContrasena(null, form({}))), '/login')
})

test('Reactivar devuelve áreas, trabajadores y vehículos a su estado activo', async () => {
  const updates = []
  const capturar = model => ({ update: async args => { updates.push([model, args]); return {} } })
  const { load, invalidated } = harness({ models: {
    area: capturar('area'), trabajador: capturar('trabajador'), vehiculo: capturar('vehiculo'),
  } })

  assert.equal(await load('src/app/tableros/areas/actions.ts').reactivarArea(null, form({ id: 'a1' })), null)
  assert.equal(await load('src/app/tableros/usuarios/actions.tsx').reactivarTrabajador(null, form({ id: 't1' })), null)
  assert.equal(await load('src/app/tableros/vehiculos/actions.ts').reactivarVehiculo(null, form({ id: 'v1' })), null)

  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [
    ['area', { where: { id: 'a1' }, data: { estado: 'Activo' } }],
    ['trabajador', { where: { id: 't1' }, data: { disponibilidad: 'Activo' } }],
    ['vehiculo', { where: { id: 'v1' }, data: { estado: 'DISPONIBLE' } }],
  ])
  assert.ok(invalidated.includes('/tableros/asistencias'))

  // Sin id no toca la base de datos; registro inexistente da un mensaje claro
  assert.match(await load('src/app/tableros/areas/actions.ts').reactivarArea(null, form({})), /Falta el identificador/)
  const { load: loadFaltante } = harness({ models: { vehiculo: { update: async () => { throw requestError('P2025') } } } })
  assert.match(await loadFaltante('src/app/tableros/vehiculos/actions.ts').reactivarVehiculo(null, form({ id: 'x' })), /ya no existe/)
})

test('Vehicle technical sheet (FichaVehiculo) validates, normalizes and upserts by vehiculoId', async () => {
  const upserts = []
  const { load, invalidated } = harness({ models: {
    fichaVehiculo: {
      findFirst: async ({ where }) => {
        const placa = where.OR.find((c) => c.placa)?.placa
        return placa === 'P-999XYZ' ? { placa, numeroChasis: null, vehiculo: { codigo: 'A-200' } } : null
      },
      upsert: async (args) => upserts.push(args),
    },
  } })
  const { guardarFichaVehiculo } = load('src/app/tableros/vehiculos/actions.ts')
  const base = { vehiculoId: 'v-1' }

  assert.match(await guardarFichaVehiculo(null, form({})), /identificador/)
  for (const anio of ['1800', '3000', '20a2', '2020.5']) {
    assert.match(await guardarFichaVehiculo(null, form({ ...base, anio })), /año/)
  }
  assert.match(await guardarFichaVehiculo(null, form({ ...base, kilometraje: '12.5' })), /kilometraje/)
  assert.match(await guardarFichaVehiculo(null, form({ ...base, combustible: 'NUCLEAR' })), /combustible/)
  assert.match(await guardarFichaVehiculo(null, form({ ...base, vencimientoSeguro: '2026-02-30' })), /fechas/)
  assert.match(await guardarFichaVehiculo(null, form({ ...base, placa: 'x'.repeat(21) })), /Placa: máximo 20/)
  assert.match(await guardarFichaVehiculo(null, form({ ...base, placa: 'p-999xyz' })), /A-200 ya tiene registrada la placa P-999XYZ/)
  assert.equal(upserts.length, 0)

  assert.equal(await guardarFichaVehiculo(null, form({
    ...base, placa: '  c-123bcd ', marca: 'Toyota', anio: '2022', kilometraje: '125,000',
    numeroChasis: 'jt1 abc', combustible: 'DIESEL', vencimientoSeguro: '2027-01-15', observaciones: '',
  })), null)
  const [{ where, create, update }] = upserts
  assert.equal(where.vehiculoId, 'v-1')
  assert.equal(create.vehiculoId, 'v-1')
  assert.equal(update.placa, 'C-123BCD')
  assert.equal(update.numeroChasis, 'JT1ABC')
  assert.equal(update.anio, 2022)
  assert.equal(update.kilometraje, 125000)
  assert.equal(update.combustible, 'DIESEL')
  assert.equal(update.vencimientoSeguro.toISOString(), '2027-01-15T00:00:00.000Z')
  assert.equal(update.observaciones, null)
  assert.equal(update.modelo, null)
  assert.ok(invalidated.includes('/tableros/vehiculos'))

  // "Sin especificar" en combustible se guarda como vacío
  await guardarFichaVehiculo(null, form({ ...base, combustible: 'SIN_DATO' }))
  assert.equal(upserts[1].update.combustible, null)

  const { estadoSeguro } = load('src/lib/ficha-vehiculo.ts')
  assert.equal(estadoSeguro(null, '2026-12-11'), 'SIN_DATO')
  assert.equal(estadoSeguro('2026-12-10', '2026-12-11'), 'VENCIDO')
  assert.equal(estadoSeguro('2026-12-11', '2026-12-11'), 'POR_VENCER')
  assert.equal(estadoSeguro('2027-01-10', '2026-12-11'), 'POR_VENCER')
  assert.equal(estadoSeguro('2027-01-11', '2026-12-11'), 'VIGENTE')
})

test('Programación por unidad: periods, rotation pattern and validation plan reuse the shift rules', async () => {
  const { load } = harness()
  const p = load('src/lib/programacion-turnos.ts')

  // Periodo: por defecto la semana actual (lunes a domingo); rango libre de hasta 31 días
  const rango = (x) => `${x.desde} ${x.hasta}`
  let per = p.calcularPeriodoProgramacion({}, '2026-12-11') // viernes
  assert.equal(rango(per), '2026-12-07 2026-12-13')
  assert.equal(`${rango(per.anterior)} | ${rango(per.siguiente)}`, '2026-11-30 2026-12-06 | 2026-12-14 2026-12-20')
  assert.equal(rango(p.calcularPeriodoProgramacion({}, '2026-12-13')), '2026-12-07 2026-12-13') // domingo
  assert.equal(rango(p.calcularPeriodoProgramacion({}, '2026-12-14')), '2026-12-14 2026-12-20') // lunes
  assert.equal(per.aviso, null)
  assert.equal(`${rango(per.atajos.quincena)} | ${rango(per.atajos.mes)}`, '2026-12-01 2026-12-15 | 2026-12-01 2026-12-31')
  per = p.calcularPeriodoProgramacion({ desde: '2026-11-16', hasta: '2026-11-30' }, '2026-12-11')
  assert.equal(`${rango(per)} ${rango(per.anterior)} ${rango(per.siguiente)}`, '2026-11-16 2026-11-30 2026-11-01 2026-11-15 2026-12-01 2026-12-15')
  assert.equal(per.titulo, 'Del 16 al 30 de noviembre de 2026')
  assert.equal(p.calcularPeriodoProgramacion({ desde: '2026-12-28', hasta: '2027-01-03' }, '2026-12-11').titulo, 'Del 28 de diciembre de 2026 al 3 de enero de 2027')
  per = p.calcularPeriodoProgramacion({ desde: '2026-12-01', hasta: '2027-03-01' }, '2026-12-11')
  assert.equal(rango(per), '2026-12-01 2026-12-31')
  assert.match(per.aviso, /máximo 31 días/)
  assert.equal(rango(p.calcularPeriodoProgramacion({ desde: '2026-12-20', hasta: '2026-12-10' }, '2026-12-11')), '2026-12-10 2026-12-20')
  assert.equal(rango(p.calcularPeriodoProgramacion({ desde: '2026-12-20' }, '2026-12-11')), '2026-12-20 2026-12-26')
  per = p.calcularPeriodoProgramacion({ desde: '2026-02-30', hasta: '2026-03-05' }, '2026-12-11')
  assert.equal(rango(per), '2026-12-07 2026-12-13')
  assert.match(per.aviso, /no son válidas/)
  assert.equal(p.diasDelRango('2026-11-16', '2026-11-30').length, 15)

  // Rotación 4 x 2 empezando en el segundo día
  assert.equal([0, 1, 2, 3, 4, 5, 6, 7].map((i) => (p.diaTrabajaEnPatron(i, 1, 4, 2) ? 'T' : 'D')).join(''), 'DTTTTDDT')

  const trabajadores = new Map([
    ['w1', { id: 'w1', nombre: 'Uno', disponibilidad: 'Activo' }],
    ['w2', { id: 'w2', nombre: 'Dos', disponibilidad: 'Activo' }],
    ['w3', { id: 'w3', nombre: 'Tres', disponibilidad: 'Activo' }],
    ['w4', { id: 'w4', nombre: 'Cuatro', disponibilidad: 'Activo' }],
    ['w5', { id: 'w5', nombre: 'Cinco', disponibilidad: 'Vacaciones' }],
  ])
  const vehiculos = new Map([
    ['v1', { id: 'v1', codigo: 'A-111', estado: 'DISPONIBLE', noPersonas: 3 }],
    ['v2', { id: 'v2', codigo: 'A-112', estado: 'DISPONIBLE', noPersonas: 3 }],
  ])
  const areas = new Map([['a1', { id: 'a1', nombre: 'Escuintla', estado: 'Activo' }]])
  const existente = { id: 't1', asignadoId: 'w1', vehiculoId: 'v1', fecha: '2026-12-12', tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', esTurnoExtra: false, asignadoNombre: 'Uno', areaNombre: 'Escuintla', vehiculoCodigo: 'A-111', comentario: null }
  const nuevo = (asignadoId, extra = {}) => ({ asignadoId, vehiculoId: 'v1', fecha: '2026-12-12', horario: 'DIURNO_07_19', areaId: 'a1', esTurnoExtra: false, ...extra })
  const plan = (crear, opciones = {}) => p.planificarProgramacion({
    crear, eliminarIds: [], existentes: [existente], trabajadores, vehiculos, areas, permitirCupoExtra: false, hoyIso: '2026-12-11', ...opciones,
  })

  // Cupo: ya hay 1, caben 2 más; el 4.º excede
  let r = plan([nuevo('w2'), nuevo('w3')])
  assert.equal(r.errores.length, 0)
  assert.equal(r.crear.length, 2)
  assert.equal(r.crear[0].tipoTurno, 'DIURNO')
  r = plan([nuevo('w2'), nuevo('w3'), nuevo('w4')])
  assert.equal(r.errores.length, 1)
  assert.match(r.errores[0].motivo, /capacidad máxima de 3/)
  assert.equal(r.errores[0].clave, 'v1|w4|2026-12-12')
  // Con cupo extra autorizado, solo el que excede queda marcado como cupo extra
  r = plan([nuevo('w2'), nuevo('w3'), nuevo('w4')], { permitirCupoExtra: true })
  assert.equal(r.errores.length, 0)
  assert.equal(r.crear.map((c) => c.esCupoExtra).join(), 'false,false,true')
  // Quitar un turno (descanso) libera el cupo
  r = plan([nuevo('w2'), nuevo('w3'), nuevo('w4')], { eliminarIds: ['t1', 'ya-no-existe'] })
  assert.equal(r.errores.length, 0)
  assert.equal(r.eliminar.length, 1)
  assert.equal(r.yaEliminados, 1)
  // La misma jornada que ya tiene, otra persona en dos unidades, fechas pasadas y personal no activo
  assert.match(plan([nuevo('w1')]).errores[0].motivo, /ya tiene un turno diurno/)
  assert.match(plan([nuevo('w2'), nuevo('w2', { vehiculoId: 'v2' })]).errores[0].motivo, /dos veces/)
  assert.match(plan([nuevo('w2', { fecha: '2026-12-10' })]).errores[0].motivo, /ya pasó/)
  assert.match(plan([nuevo('w5')]).errores[0].motivo, /Vacaciones/)
  assert.match(plan([], { eliminarIds: ['t1'], hoyIso: '2026-12-13' }).errores[0].motivo, /ya pasó/)
  // Doble jornada: sin marcar turno extra no se puede; marcado como extra sí (en otra unidad o en la misma)
  assert.match(plan([nuevo('w1', { vehiculoId: 'v2', horario: 'NOCTURNO_19_07' })]).errores[0].motivo, /turno extra/)
  r = plan([nuevo('w1', { vehiculoId: 'v2', horario: 'NOCTURNO_19_07', esTurnoExtra: true })])
  assert.equal(r.errores.length, 0)
  assert.equal(`${r.crear[0].tipoTurno}/${r.crear[0].esTurnoExtra}`, 'NOCTURNO/true')
  assert.equal(plan([nuevo('w1', { horario: 'NOCTURNO_19_07', esTurnoExtra: true })]).errores.length, 0)
  // ...pero el extra no puede traslaparse con su turno (07–19 termina después de las 18:00)
  assert.match(plan([nuevo('w1', { horario: 'NOCTURNO_18_06', esTurnoExtra: true })]).errores[0].motivo, /se traslapa/)
  // ...ni caer en la misma jornada que ya trabaja
  assert.match(plan([nuevo('w1', { esTurnoExtra: true })]).errores[0].motivo, /ya tiene un turno diurno/)
  // Turno normal y turno extra nuevos el mismo día (ninguno guardado todavía)
  r = plan([nuevo('w2', { horario: 'NOCTURNO_19_07', esTurnoExtra: true }), nuevo('w2')])
  assert.equal(r.errores.length, 0)
  assert.equal(r.crear.map((c) => `${c.tipoTurno}:${c.esTurnoExtra}`).join(), 'DIURNO:false,NOCTURNO:true')
  // Extra en su día de descanso (sin otro turno ese día)
  assert.equal(plan([nuevo('w3', { esTurnoExtra: true })]).errores.length, 0)
  // El extra también cuenta para el cupo de la unidad en su jornada
  assert.match(plan([nuevo('w2'), nuevo('w3'), nuevo('w4', { esTurnoExtra: true })]).errores[0].motivo, /capacidad máxima/)

  // Horario propuesto para el extra: jornada contraria, el más pegado sin traslaparse
  assert.equal(
    ['DIURNO_06_18', 'DIURNO_07_19', 'DIURNO_08_20', 'DIURNO_09_21', 'NOCTURNO_18_06', 'NOCTURNO_19_07', 'NOCTURNO_21_09']
      .map((h) => p.horarioExtraAutomatico(h, 'DIURNO_07_19')).join(),
    'NOCTURNO_18_06,NOCTURNO_19_07,NOCTURNO_20_08,NOCTURNO_21_09,DIURNO_06_18,DIURNO_07_19,DIURNO_09_21',
  )
  assert.equal(p.horarioExtraAutomatico(null, 'NOCTURNO_20_08'), 'NOCTURNO_20_08')
})

test('Programación por unidad: the save action is admin-only, validates input and saves all-or-nothing with audit', async () => {
  for (const options of [{ user: null }, { role: 'TRABAJADOR' }]) {
    const { guardarProgramacion } = harness(options).load('src/app/tableros/programacion/actions.ts')
    const r = await guardarProgramacion({ crear: [], eliminarIds: [] })
    assert.equal(r.ok, false)
    assert.match(r.mensaje, /No estás autenticado|No tienes permisos/)
  }

  const escrito = { borrados: [], creados: [], auditoria: [] }
  const tx = {
    $executeRaw: async () => 1,
    turnoDiario: {
      findMany: async () => [{ id: 't-old', asignadoId: 'w1', asignadoNombre: 'Uno', vehiculoId: 'v1', vehiculoCodigo: 'A-111', fecha: new Date('2099-01-05T12:00:00Z'), tipoTurno: 'DIURNO', horario: 'DIURNO_07_19', esTurnoExtra: false, areaNombre: 'Escuintla', comentario: null }],
      deleteMany: async (args) => escrito.borrados.push(...args.where.id.in),
      createMany: async (args) => escrito.creados.push(...args.data),
    },
    snapshotTurno: { createMany: async (args) => escrito.auditoria.push(...args.data) },
  }
  const { load, invalidated } = harness({ models: {
    $transaction: async (fn) => fn(tx),
    trabajador: { findMany: async () => [{ id: 'w2', nombre: 'Dos', disponibilidad: 'Activo', puesto: 'Liniero' }] },
    vehiculo: { findMany: async () => [{ id: 'v1', codigo: 'A-111', estado: 'DISPONIBLE', noPersonas: 3 }] },
    area: { findMany: async () => [{ id: 'a1', nombre: 'Escuintla', estado: 'Activo' }] },
    turnoDiario: { findMany: async () => [{ fecha: new Date('2099-01-05T12:00:00Z') }] },
  } })
  const { guardarProgramacion } = load('src/app/tableros/programacion/actions.ts')

  for (const malo of [null, {}, { crear: 'x', eliminarIds: [] }, { crear: [{ asignadoId: 'w2', vehiculoId: 'v1', fecha: '2099-02-30', horario: 'DIURNO_07_19', areaId: 'a1' }], eliminarIds: [] }, { crear: [{ asignadoId: 'w2', vehiculoId: 'v1', fecha: '2099-01-05', horario: 'INVENTADO', areaId: 'a1' }], eliminarIds: [] }]) {
    assert.match((await guardarProgramacion(malo)).mensaje, /no son válidos/)
  }
  assert.match((await guardarProgramacion({ crear: [], eliminarIds: [] })).mensaje, /No hay cambios/)

  const r = await guardarProgramacion({
    crear: [{ asignadoId: 'w2', vehiculoId: 'v1', fecha: '2099-01-05', horario: 'DIURNO_07_19', areaId: 'a1' }],
    eliminarIds: ['t-old'],
    permitirCupoExtra: false,
  })
  assert.equal(r.ok, true)
  assert.equal(`${r.creados}/${r.eliminados}`, '1/1')
  assert.equal(escrito.creados[0].esTurnoExtra, false)
  assert.equal(escrito.borrados.join(), 't-old')
  assert.equal(escrito.creados[0].asignadoNombre, 'Dos')
  assert.equal(escrito.creados[0].fecha.toISOString(), '2099-01-05T12:00:00.000Z')
  assert.equal(escrito.creados[0].estado, 'TRABAJO_12')
  assert.equal(escrito.creados[0].registradoPor, 'Test admin')
  assert.equal(escrito.auditoria.map((a) => a.accion).join(), 'CREACION,ELIMINACION')
  assert.ok(invalidated.includes('/tableros/programacion'))

  // Turno extra desde la cuadrícula: se guarda marcado como extra y queda en la auditoría
  assert.match((await guardarProgramacion({ crear: [{ asignadoId: 'w2', vehiculoId: 'v1', fecha: '2099-01-05', horario: 'DIURNO_07_19', areaId: 'a1', esTurnoExtra: 'si' }], eliminarIds: [] })).mensaje, /no son válidos/)
  escrito.creados.length = 0
  escrito.auditoria.length = 0
  const extra = await guardarProgramacion({
    crear: [{ asignadoId: 'w2', vehiculoId: 'v1', fecha: '2099-01-05', horario: 'NOCTURNO_19_07', areaId: 'a1', esTurnoExtra: true }],
    eliminarIds: [],
  })
  assert.equal(extra.ok, true)
  assert.match(extra.mensaje, /1 turno creado \(1 turno extra\)/)
  assert.equal(`${escrito.creados[0].tipoTurno}/${escrito.creados[0].esTurnoExtra}`, 'NOCTURNO/true')
  assert.equal(escrito.auditoria[0].esTurnoExtra, true)
  assert.match(escrito.auditoria[0].comentario, /Turno extra/)
})

test('Programación por unidad: changing the hour of a saved shift reuses the rules and keeps the shift', async () => {
  const p = harness().load('src/lib/programacion-turnos.ts')
  const trabajadores = new Map(['w1', 'w2', 'w3'].map((id) => [id, { id, nombre: id, disponibilidad: 'Activo' }]))
  trabajadores.set('w4', { id: 'w4', nombre: 'w4', disponibilidad: 'Vacaciones' })
  const vehiculos = new Map([['v1', { id: 'v1', codigo: 'A-115', estado: 'DISPONIBLE', noPersonas: 1 }]])
  const turno = (id, asignadoId, horario, extra = {}) => ({ id, asignadoId, vehiculoId: 'v1', fecha: '2027-01-05', tipoTurno: p.jornadaDeHorario(horario), horario, esTurnoExtra: false, asignadoNombre: asignadoId, areaNombre: 'Escuintla', vehiculoCodigo: 'A-115', comentario: null, ...extra })
  const plan = (existentes, cambiar, opciones = {}) => p.planificarProgramacion({
    crear: [], cambiar, eliminarIds: [], existentes, trabajadores, vehiculos, areas: new Map(), permitirCupoExtra: false, hoyIso: '2027-01-01', ...opciones,
  })
  const a = turno('a', 'w1', 'DIURNO_08_20')

  // De día a noche
  let r = plan([a], [{ id: 'a', horario: 'NOCTURNO_21_09' }])
  assert.equal(r.errores.length, 0)
  assert.equal(`${r.cambiar[0].tipoTurno}/${r.cambiar[0].cambiaJornada}/${r.cambiar[0].esCupoExtra}`, 'NOCTURNO/true/false')
  // La misma hora no es un cambio; si además se elimina, gana la eliminación
  assert.equal(plan([a], [{ id: 'a', horario: 'DIURNO_08_20' }]).cambiar.length, 0)
  r = plan([a], [{ id: 'a', horario: 'NOCTURNO_21_09' }], { eliminarIds: ['a'] })
  assert.equal(`${r.cambiar.length}/${r.eliminar.length}`, '0/1')
  // Fecha pasada, turno que ya no existe y personal no activo
  assert.match(plan([a], [{ id: 'a', horario: 'NOCTURNO_21_09' }], { hoyIso: '2027-01-06' }).errores[0].motivo, /ya pasó/)
  assert.match(plan([], [{ id: 'a', horario: 'NOCTURNO_21_09' }]).errores[0].motivo, /ya no existe/)
  assert.match(plan([turno('d', 'w4', 'DIURNO_08_20')], [{ id: 'd', horario: 'DIURNO_07_19' }]).errores[0].motivo, /Vacaciones/)

  // Cupo: la noche está llena; con cupo extra autorizado se permite y queda marcado
  const noche = turno('b', 'w2', 'NOCTURNO_20_08')
  assert.match(plan([a, noche], [{ id: 'a', horario: 'NOCTURNO_21_09' }]).errores[0].motivo, /capacidad máxima/)
  assert.equal(plan([a, noche], [{ id: 'a', horario: 'NOCTURNO_21_09' }], { permitirCupoExtra: true }).cambiar[0].esCupoExtra, true)
  // En la misma jornada ya ocupaba su lugar: no vuelve a pedir cupo aunque la unidad esté pasada
  assert.equal(plan([a, turno('c', 'w3', 'DIURNO_07_19')], [{ id: 'a', horario: 'DIURNO_07_19' }]).errores.length, 0)
  // Dos personas intercambian día y noche en el mismo guardado
  assert.equal(plan([a, noche], [{ id: 'a', horario: 'NOCTURNO_20_08' }, { id: 'b', horario: 'DIURNO_08_20' }]).errores.length, 0)

  // Doble jornada: no puede traslaparse ni caer en la jornada de su otro turno; sí intercambiarse
  const dia = turno('a', 'w1', 'DIURNO_07_19')
  const extra = turno('e', 'w1', 'NOCTURNO_19_07', { esTurnoExtra: true })
  assert.match(plan([dia, extra], [{ id: 'a', horario: 'DIURNO_08_20' }]).errores[0].motivo, /se traslapa/)
  assert.match(plan([dia, extra], [{ id: 'a', horario: 'NOCTURNO_21_09' }]).errores[0].motivo, /ya tiene un turno nocturno/)
  r = plan([dia, extra], [{ id: 'a', horario: 'NOCTURNO_19_07' }, { id: 'e', horario: 'DIURNO_07_19' }])
  assert.equal(r.errores.length, 0)
  assert.equal(r.cambiar.length, 2)

  // Al guardar: se edita el mismo turno (no se borra ni se crea) y queda una edición en la auditoría
  const ops = []
  const guardado = { ...a, fecha: new Date('2099-01-05T12:00:00Z'), comentario: 'Nota' }
  const auditoria = []
  const tx = {
    $executeRaw: async () => 1,
    turnoDiario: {
      findMany: async () => [guardado],
      updateMany: async (args) => ops.push(['soltar', args.where.id.in.join(), args.data.asignadoId]),
      update: async (args) => ops.push(['editar', args.where.id, args.data]),
    },
    snapshotTurno: { createMany: async (args) => auditoria.push(...args.data) },
  }
  const { load } = harness({ models: {
    $transaction: async (fn) => fn(tx),
    trabajador: { findMany: async (args) => [...trabajadores.values()].filter((t) => args.where.id.in.includes(t.id)) },
    vehiculo: { findMany: async (args) => [...vehiculos.values()].filter((v) => args.where.id.in.includes(v.id)) },
    area: { findMany: async () => [] },
    turnoDiario: { findMany: async () => [guardado] },
  } })
  const { guardarProgramacion } = load('src/app/tableros/programacion/actions.ts')
  for (const cambiar of ['x', [null], [{ id: 'a' }], [{ id: 'a', horario: 'INVENTADO' }]]) {
    assert.match((await guardarProgramacion({ crear: [], cambiar, eliminarIds: [] })).mensaje, /no son válidos/)
  }
  r = await guardarProgramacion({ crear: [], cambiar: [{ id: 'a', horario: 'NOCTURNO_21_09' }], eliminarIds: [] })
  assert.equal(r.ok, true)
  assert.match(r.mensaje, /1 turno con hora nueva/)
  assert.equal(JSON.stringify(ops), JSON.stringify([
    ['soltar', 'a', null],
    ['editar', 'a', { horario: 'NOCTURNO_21_09', tipoTurno: 'NOCTURNO', asignadoId: 'w1', esCupoExtra: false }],
  ]))
  assert.equal(`${auditoria.length}/${auditoria[0].accion}/${auditoria[0].hora}`, '1/EDICION/NOCTURNO_21_09')
  assert.match(auditoria[0].comentario, /Antes 08:00 – 20:00, ahora 21:00 – 09:00 · Nota/)

  // En la misma jornada solo cambia la hora
  ops.length = 0
  await guardarProgramacion({ crear: [], cambiar: [{ id: 'a', horario: 'DIURNO_07_19' }], eliminarIds: [] })
  assert.equal(JSON.stringify(ops), JSON.stringify([['editar', 'a', { horario: 'DIURNO_07_19' }]]))
})

test('Tema claro/oscuro: la preferencia se lee de una cookie duradera y se renueva al abrir una página', async () => {
  const t = harness().load('src/lib/tema.ts')
  assert.equal([undefined, '', 'claro', 'oscuro', 'x"; hack'].map(t.leerTema).join(), 'claro,claro,claro,oscuro,claro')
  assert.equal(t.textoCookieTema('oscuro', true), 'fte-tema=oscuro; path=/; max-age=34560000; samesite=lax; secure')
  assert.doesNotMatch(t.textoCookieTema('claro', false), /secure/)

  // El proxy la renueva solo cuando se abre una página completa, no en peticiones de fondo
  const puestas = []
  const codigo = ts.transpileModule(readFileSync(resolve('src/proxy.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  runInNewContext(codigo, { exports, require: (n) => (n === '@/lib/tema' ? t : n === '@/utils/supabase/middleware' ? { updateSession: async () => ({ cookies: { set: (...a) => puestas.push(a) } }) } : {}) })
  const pedir = (valor, destino) => exports.proxy({
    cookies: { get: () => (valor ? { value: valor } : undefined) }, headers: new Headers({ 'sec-fetch-dest': destino }), nextUrl: { protocol: 'https:' },
  })
  await pedir('oscuro', 'empty')
  await pedir(undefined, 'document')
  assert.equal(puestas.length, 0)
  await pedir('oscuro', 'document')
  assert.equal(`${puestas[0][0]}=${puestas[0][1]} ${puestas[0][2].maxAge} ${puestas[0][2].secure}`, 'fte-tema=oscuro 34560000 true')
})

test('Horas extra sueltas: duration, daily cap, date window and overlap with shifts', async () => {
  const { load } = harness()
  const h = load('src/lib/horas-extra.ts')

  assert.equal(h.formatearDuracion(120), '2 h')
  assert.equal(h.formatearDuracion(90), '1 h 30 min')
  assert.equal(h.formatearDuracion(45), '45 min')
  assert.equal(h.minutosAHoras(90), 1.5)
  assert.equal(h.textoHorarioHoraExtra('19:00', 150), '19:00 – 21:30')
  assert.equal(h.textoHorarioHoraExtra('23:00', 180), '23:00 – 02:00 (día sig.)')
  assert.equal(h.textoHorarioHoraExtra(null, 60), '')

  // Duración: 15 min a 12 h, de 15 en 15
  assert.equal(h.leerDuracion('2', '30'), 150)
  assert.equal(h.leerDuracion('12', '0'), 720)
  for (const [hh, mm] of [['0', '0'], ['0', '10'], ['12', '15'], ['13', '0'], ['-1', '0'], ['a', '0']]) {
    assert.equal(h.leerDuracion(hh, mm), null, `${hh}:${mm}`)
  }

  // Ventana de ±31 días
  assert.equal(h.validarVentanaHoraExtra('2026-11-10', '2026-12-11'), null)
  assert.match(h.validarVentanaHoraExtra('2026-11-09', '2026-12-11'), /últimos 31 días/)
  assert.match(h.validarVentanaHoraExtra('2027-01-12', '2026-12-11'), /anticipación/)

  const base = { nombreTrabajador: 'Raúl', fecha: '2026-12-11', minutos: 120, horaInicio: null, otrasDelDia: [], turnosCercanos: [] }
  assert.equal(h.validarHoraExtra(base), null)
  // Tope de 12 h de horas extra al día
  assert.match(h.validarHoraExtra({ ...base, minutos: 120, otrasDelDia: [{ minutos: 660, horaInicio: null }] }), /pasaría de 12 h/)
  // Al salir del turno 07-19: 19:00 está bien; 18:00 se cruza
  const turnoDia = [{ fecha: '2026-12-11', horario: 'DIURNO_07_19' }]
  assert.equal(h.validarHoraExtra({ ...base, horaInicio: '19:00', turnosCercanos: turnoDia }), null)
  assert.match(h.validarHoraExtra({ ...base, horaInicio: '18:00', turnosCercanos: turnoDia }), /se cruzan con el turno de ese día/)
  // Antes del turno: 05:00–07:00 está bien
  assert.equal(h.validarHoraExtra({ ...base, horaInicio: '05:00', turnosCercanos: turnoDia }), null)
  // El nocturno del día anterior (19-07) termina a las 07:00 de este día
  const nocheAnterior = [{ fecha: '2026-12-10', horario: 'NOCTURNO_19_07' }]
  assert.match(h.validarHoraExtra({ ...base, horaInicio: '06:00', turnosCercanos: nocheAnterior }), /del día anterior/)
  assert.equal(h.validarHoraExtra({ ...base, horaInicio: '07:00', turnosCercanos: nocheAnterior }), null)
  // Horas extra que se pasan de medianoche y chocan con el turno del día siguiente
  assert.match(h.validarHoraExtra({ ...base, horaInicio: '22:00', minutos: 600, turnosCercanos: [{ fecha: '2026-12-12', horario: 'DIURNO_07_19' }] }), /del día siguiente/)
  // Dos registros de horas extra de la misma persona que se cruzan
  assert.match(h.validarHoraExtra({ ...base, horaInicio: '20:00', otrasDelDia: [{ minutos: 120, horaInicio: '19:00' }] }), /otras horas extra/)
  assert.equal(h.validarHoraExtra({ ...base, horaInicio: '21:00', otrasDelDia: [{ minutos: 120, horaInicio: '19:00' }] }), null)
})

test('Horas extra sueltas: actions validate, save with audit and respect the editable window', async () => {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const escrito = { creados: [], auditoria: [], borrados: [] }
  const tx = {
    $executeRaw: async () => 1,
    horaExtra: {
      findMany: async () => [{ minutos: 60, horaInicio: '21:00' }],
      create: async (args) => escrito.creados.push(args.data),
      update: async () => ({}),
      delete: async (args) => escrito.borrados.push(args.where.id),
    },
    turnoDiario: { findMany: async () => [{ fecha: new Date(`${hoy}T12:00:00Z`), horario: 'DIURNO_07_19' }] },
    snapshotTurno: { create: async (args) => escrito.auditoria.push(args.data) },
  }
  const { load, invalidated } = harness({ models: {
    $transaction: async (fn) => fn(tx),
    trabajador: { findUnique: async ({ where }) => (where.id === 'w-vac' ? { id: 'w-vac', nombre: 'Ana', disponibilidad: 'Vacaciones' } : { id: 'w1', nombre: 'Raúl', disponibilidad: 'Activo', puesto: 'Liniero' }) },
    vehiculo: { findUnique: async () => ({ id: 'v1', codigo: 'A-111', estado: 'DISPONIBLE' }) },
    area: { findUnique: async () => ({ id: 'a1', nombre: 'Escuintla', estado: 'Activo' }) },
    horaExtra: { findUnique: async ({ where }) => (where.id === 'viejo' ? { id: 'viejo', fecha: new Date('2020-01-01T12:00:00Z') } : { id: 'he1', fecha: new Date(`${hoy}T12:00:00Z`), minutos: 60, horaInicio: null, asignadoNombre: 'Raúl', areaNombre: null, vehiculoCodigo: 'A-111', motivo: 'Falla' }) },
  } })
  const { crearHoraExtra, actualizarHoraExtra, eliminarHoraExtra } = load('src/app/tableros/horas-extra/actions.ts')
  const valido = { asignadoId: 'w1', fecha: hoy, horas: '2', minutos: '0', horaInicio: '19:00', vehiculoId: 'v1', areaId: 'a1', motivo: 'Falla en línea, reparación urgente' }

  assert.match(await crearHoraExtra(null, form({ ...valido, asignadoId: '' })), /trabajador y la fecha/)
  assert.match(await crearHoraExtra(null, form({ ...valido, fecha: '2026-02-30' })), /fecha no es válida/)
  assert.match(await crearHoraExtra(null, form({ ...valido, horas: '0', minutos: '0' })), /15 minutos a 12 horas/)
  assert.match(await crearHoraExtra(null, form({ ...valido, horaInicio: '25:00' })), /hora de inicio/)
  assert.match(await crearHoraExtra(null, form({ ...valido, motivo: ' ' })), /motivo/)
  assert.match(await crearHoraExtra(null, form({ ...valido, fecha: '2020-01-01' })), /últimos 31 días/)
  assert.match(await crearHoraExtra(null, form({ ...valido, asignadoId: 'w-vac' })), /registrar horas extra a Ana.*Vacaciones/)
  // 18:00 se cruza con su turno 07-19; 20:00–22:00 se cruza con sus otras horas extra (21:00–22:00)
  assert.match(await crearHoraExtra(null, form({ ...valido, horaInicio: '18:00' })), /se cruzan con el turno/)
  assert.match(await crearHoraExtra(null, form({ ...valido, horaInicio: '20:00' })), /otras horas extra/)
  assert.equal(escrito.creados.length, 0)

  assert.equal(await crearHoraExtra(null, form(valido)), null)
  assert.equal(escrito.creados[0].minutos, 120)
  assert.equal(escrito.creados[0].asignadoNombre, 'Raúl')
  assert.equal(escrito.creados[0].vehiculoCodigo, 'A-111')
  assert.equal(escrito.creados[0].registradoPor, 'Test admin')
  assert.equal(escrito.auditoria[0].tipoTurno, 'HORAS_EXTRA')
  assert.equal(escrito.auditoria[0].hora, '19:00 – 21:00 · 2 h')
  assert.equal(escrito.auditoria[0].accion, 'CREACION')
  assert.ok(invalidated.includes('/tableros/horas-extra'))

  assert.equal(await actualizarHoraExtra(null, form({ ...valido, id: 'he1', horaInicio: '' })), null)
  assert.equal(escrito.auditoria[1].accion, 'EDICION')
  assert.match(await actualizarHoraExtra(null, form({ ...valido, id: 'viejo' })), /últimos 31 días/)

  assert.equal(await eliminarHoraExtra(null, form({ id: 'he1' })), null)
  assert.equal(escrito.borrados.join(), 'he1')
  assert.equal(escrito.auditoria[2].accion, 'ELIMINACION')
  assert.match(await eliminarHoraExtra(null, form({ id: 'viejo' })), /últimos 31 días/)
})

test('Reports include loose overtime hours in the consolidated totals and build PDF and Excel', async () => {
  const turno = (id, asignado, fecha, extra = false) => ({
    id, fecha: new Date(`${fecha}T12:00:00Z`), horario: 'DIURNO_07_19', tipoTurno: 'DIURNO', esTurnoExtra: extra, esCupoExtra: false,
    asignado: { nombre: asignado, puesto: 'Liniero' }, vehiculo: { codigo: 'A-111' }, area: { nombre: 'Escuintla' },
    asignadoNombre: asignado, vehiculoCodigo: 'A-111', areaNombre: 'Escuintla', registradoPor: 'Admin', comentario: null,
  })
  const horaExtra = (id, nombre, fecha, minutos, horaInicio = null) => ({
    id, asignadoNombre: nombre, fecha: new Date(`${fecha}T12:00:00Z`), minutos, horaInicio,
    vehiculoCodigo: 'A-111', areaNombre: 'Escuintla', motivo: 'Trabajo urgente', registradoPor: 'Admin',
  })
  let filtroHorasExtra = null
  const { load } = harness({ models: {
    snapshotTurno: { findMany: async () => [] },
    turnoDiario: { findMany: async () => [turno('t1', 'Raúl', '2026-12-07'), turno('t2', 'Raúl', '2026-12-08', true)] },
    horaExtra: { findMany: async ({ where }) => { filtroHorasExtra = where; return [horaExtra('h1', 'Raúl', '2026-12-07', 90, '19:00'), horaExtra('h2', 'Ana', '2026-12-08', 120)] } },
  } })
  const { obtenerDatosExportacion } = load('src/lib/reportes-exportacion.ts')
  const datos = await obtenerDatosExportacion('/api/historial/exportar?tipo=completo&desde=2026-12-01&hasta=2026-12-15&vehiculoId=v1')

  assert.equal(filtroHorasExtra.vehiculoId, 'v1')
  assert.equal(datos.kpis.horasExtraSueltas, 3.5)
  assert.equal(datos.kpis.registrosHorasExtra, 2)
  assert.equal(datos.kpis.totalHoras, 24) // solo turnos × 12
  const raul = datos.consolidadoTrabajadores.find((w) => w.trabajador === 'Raúl')
  assert.equal(`${raul.horasNormales}/${raul.horasExtras}/${raul.horasExtraSueltas}/${raul.totalHoras}`, '12/12/1.5/25.5')
  const ana = datos.consolidadoTrabajadores.find((w) => w.trabajador === 'Ana')
  assert.equal(`${ana.totalTurnos}/${ana.horasExtraSueltas}/${ana.totalHoras}`, '0/2/2')
  assert.equal(datos.horasExtraDetalle[0].horario, '19:00 – 20:30')
  assert.equal(datos.horasExtraDetalle[0].duracion, '1 h 30 min')

  // Filtros que excluyen las horas extra sueltas
  for (const q of ['extra=NO', 'tipoTurno=NOCTURNO', 'tipo=auditoria']) {
    filtroHorasExtra = null
    const d = await obtenerDatosExportacion(`/api/historial/exportar?desde=2026-12-01&hasta=2026-12-15&${q}`)
    assert.equal(filtroHorasExtra, null, q)
    assert.equal(d.horasExtraDetalle.length, 0, q)
  }

  // Los archivos se generan con la hoja y la sección nuevas
  const excel = await load('src/lib/reportes/excel/index.ts').generarExcelReporte(datos)
  assert.ok(excel.byteLength > 1000)
  const ExcelJS = require('exceljs')
  const libro = new ExcelJS.Workbook()
  await libro.xlsx.load(Buffer.from(excel))
  assert.ok(libro.getWorksheet('Horas Extra'))
  assert.equal(libro.getWorksheet('Turnos Extras y Consolidado').getRow(6).getCell(11).value, 'H. EXTRA SUELTAS')
  const pdf = load('src/lib/reportes/pdf/index.ts').generarPdfReporte(datos)
  assert.ok(pdf.byteLength > 1000)
})
