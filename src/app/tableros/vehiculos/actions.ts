'use server'

import { prisma } from '@/lib/prisma'
import { verificarAdmin } from '@/lib/auth'
import { formText, isEnumValue } from '@/lib/form-validation'
import { ESTADOS_VEHICULO } from '@/lib/estados-vehiculo'
import { revalidatePath } from 'next/cache'
import { Prisma, TipoCombustible, TipoVehiculo } from '@prisma/client'

export async function crearVehiculo(prevState: string | null, formData: FormData) {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error

  const codigo = formText(formData, 'codigo')
  const tipo = formText(formData, 'tipo')
  const noPersonas = Number(formText(formData, 'noPersonas'))

  if (!codigo || !isEnumValue(TipoVehiculo, tipo) || !Number.isInteger(noPersonas) || noPersonas < 1) {
    return 'Faltan datos obligatorios o el número de personas es inválido.'
  }

  try {
    await prisma.vehiculo.create({
      data: {
        codigo: codigo.trim(),
        tipo,
        noPersonas,
        estado: ESTADOS_VEHICULO.DISPONIBLE,
      },
    })

    revalidatePath('/tableros')
    revalidatePath('/tableros/vehiculos')
    revalidatePath('/tableros/usuarios')
    revalidatePath('/tableros/asistencias')
    return null
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return `Ya existe un vehículo registrado con el código ${codigo}.`
    }
    return 'Ocurrió un error inesperado al guardar el vehículo.'
  }
}

export async function actualizarVehiculo(prevState: string | null, formData: FormData) {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error

  const id = formText(formData, 'id')
  const codigo = formText(formData, 'codigo')
  const tipo = formText(formData, 'tipo')
  const noPersonas = Number(formText(formData, 'noPersonas'))
  const estadoRaw = formText(formData, 'estado')

  if (!id) {
    return 'Falta el identificador del vehículo.'
  }

  if (!codigo || !isEnumValue(TipoVehiculo, tipo) || !Number.isInteger(noPersonas) || noPersonas < 1) {
    return 'Faltan datos obligatorios o el número de personas es inválido.'
  }

  const estado = estadoRaw || ESTADOS_VEHICULO.DISPONIBLE
  if (!isEnumValue(ESTADOS_VEHICULO, estado)) {
    return 'Selecciona un estado válido para el vehículo.'
  }

  try {
    await prisma.vehiculo.update({
      where: { id },
      data: {
        codigo: codigo.trim(),
        tipo,
        noPersonas,
        estado,
      },
    })

    // Si el vehículo sale definitivamente de la flota, liberamos trabajadores asignados
    if (
      estado === ESTADOS_VEHICULO.DADO_DE_BAJA ||
      estado === ESTADOS_VEHICULO.VENDIDO
    ) {
      await prisma.trabajador.updateMany({
        where: { vehiculoId: id },
        data: { vehiculoId: null },
      })
    }

    revalidatePath('/tableros')
    revalidatePath('/tableros/vehiculos')
    revalidatePath('/tableros/usuarios')
    revalidatePath('/tableros/asistencias')
    return null
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return `Ya existe otro vehículo registrado con el código ${codigo}.`
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return 'Este vehículo ya no existe.'
    }
    console.error(error)
    return 'Ocurrió un error inesperado al actualizar el vehículo.'
  }
}

export async function eliminarVehiculo(prevState: string | null, formData: FormData) {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error

  const id = formText(formData, 'id')

  if (!id) {
    return 'Falta el identificador del vehículo.'
  }

  try {
    // Baja lógica: no se elimina de la base de datos, pasa a "Dado de Baja / Chatarra"
    // y libera cualquier trabajador que la tuviera asignada como unidad fija.
    await prisma.vehiculo.update({
      where: { id },
      data: {
        estado: ESTADOS_VEHICULO.DADO_DE_BAJA,
      },
    })

    await prisma.trabajador.updateMany({
      where: { vehiculoId: id },
      data: { vehiculoId: null },
    })
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return 'Este vehículo ya fue eliminado o no existe.'
    }
    console.error(error)
    return 'Ocurrió un error al dar de baja el vehículo.'
  }

  revalidatePath('/tableros')
  revalidatePath('/tableros/vehiculos')
  revalidatePath('/tableros/usuarios')
  revalidatePath('/tableros/asistencias')
  return null
}

export async function reactivarVehiculo(prevState: string | null, formData: FormData) {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error

  const id = formText(formData, 'id')
  if (!id) return 'Falta el identificador del vehículo.'

  try {
    await prisma.vehiculo.update({
      where: { id },
      data: { estado: ESTADOS_VEHICULO.DISPONIBLE },
    })
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return 'Este vehículo ya no existe.'
    }
    console.error(error)
    return 'Ocurrió un error al reactivar el vehículo.'
  }

  revalidatePath('/tableros')
  revalidatePath('/tableros/vehiculos')
  revalidatePath('/tableros/usuarios')
  revalidatePath('/tableros/asistencias')
  return null
}

// ── Ficha técnica (tabla FichaVehiculo) ──────────────────────────────────────────────

const ANIO_MINIMO = 1950
const KILOMETRAJE_MAXIMO = 5_000_000

/** Texto opcional: null si viene vacío; error si pasa del largo permitido. */
function textoOpcional(formData: FormData, name: string, etiqueta: string, max = 80): string | null | { error: string } {
  const valor = formText(formData, name).trim().replace(/\s+/g, ' ')
  if (!valor) return null
  if (valor.length > max) return { error: `${etiqueta}: máximo ${max} caracteres.` }
  return valor
}

/** Entero opcional (acepta "120,500" o "120 500"); null si viene vacío. */
function enteroOpcional(formData: FormData, name: string): number | null | 'invalido' {
  const valor = formText(formData, name).trim().replace(/[\s,]/g, '')
  if (!valor) return null
  if (!/^\d+$/.test(valor)) return 'invalido'
  return Number(valor)
}

/** Fecha "solo día" opcional (YYYY-MM-DD) guardada a medianoche UTC; null si viene vacía. */
function fechaOpcional(formData: FormData, name: string): Date | null | 'invalida' {
  const valor = formText(formData, name).trim()
  if (!valor) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return 'invalida'
  const fecha = new Date(`${valor}T00:00:00Z`)
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor ? fecha : 'invalida'
}

export async function guardarFichaVehiculo(prevState: string | null, formData: FormData) {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error

  const vehiculoId = formText(formData, 'vehiculoId')
  if (!vehiculoId) return 'Falta el identificador del vehículo.'

  const textos = {
    placa: textoOpcional(formData, 'placa', 'Placa', 20),
    marca: textoOpcional(formData, 'marca', 'Marca', 60),
    modelo: textoOpcional(formData, 'modelo', 'Modelo / línea', 60),
    color: textoOpcional(formData, 'color', 'Color', 40),
    numeroChasis: textoOpcional(formData, 'numeroChasis', 'No. de chasis (VIN)', 40),
    numeroMotor: textoOpcional(formData, 'numeroMotor', 'No. de motor', 40),
    cilindrada: textoOpcional(formData, 'cilindrada', 'Cilindrada', 20),
    tarjetaCirculacion: textoOpcional(formData, 'tarjetaCirculacion', 'Tarjeta de circulación', 40),
    aseguradora: textoOpcional(formData, 'aseguradora', 'Aseguradora', 80),
    numeroPoliza: textoOpcional(formData, 'numeroPoliza', 'No. de póliza', 40),
    observaciones: textoOpcional(formData, 'observaciones', 'Observaciones', 1000),
  }
  for (const valor of Object.values(textos)) {
    if (valor && typeof valor === 'object') return valor.error
  }
  const t = textos as Record<keyof typeof textos, string | null>

  // Placa y chasis se comparan sin importar mayúsculas: se guardan siempre en mayúsculas.
  const placa = t.placa?.toUpperCase() ?? null
  const numeroChasis = t.numeroChasis?.toUpperCase().replace(/\s/g, '') ?? null
  const numeroMotor = t.numeroMotor?.toUpperCase() ?? null

  const anio = enteroOpcional(formData, 'anio')
  const anioMaximo = new Date().getFullYear() + 1
  if (anio === 'invalido' || (anio !== null && (anio < ANIO_MINIMO || anio > anioMaximo))) {
    return `El año debe ser un número entre ${ANIO_MINIMO} y ${anioMaximo}.`
  }

  const kilometraje = enteroOpcional(formData, 'kilometraje')
  if (kilometraje === 'invalido' || (kilometraje !== null && kilometraje > KILOMETRAJE_MAXIMO)) {
    return 'El kilometraje debe ser un número entero sin decimales (ej. 125000).'
  }

  const combustibleRaw = formText(formData, 'combustible')
  const combustible = combustibleRaw && combustibleRaw !== 'SIN_DATO' ? combustibleRaw : null
  if (combustible !== null && !isEnumValue(TipoCombustible, combustible)) {
    return 'Selecciona un tipo de combustible válido.'
  }

  const vencimientoSeguro = fechaOpcional(formData, 'vencimientoSeguro')
  const fechaAdquisicion = fechaOpcional(formData, 'fechaAdquisicion')
  if (vencimientoSeguro === 'invalida' || fechaAdquisicion === 'invalida') {
    return 'Revisa las fechas: alguna no es válida.'
  }

  // Aviso claro antes de chocar con el índice único de la base de datos.
  if (placa || numeroChasis) {
    const repetida = await prisma.fichaVehiculo.findFirst({
      where: {
        vehiculoId: { not: vehiculoId },
        OR: [...(placa ? [{ placa }] : []), ...(numeroChasis ? [{ numeroChasis }] : [])],
      },
      select: { placa: true, numeroChasis: true, vehiculo: { select: { codigo: true } } },
    })
    if (repetida) {
      const campo = placa && repetida.placa === placa ? `la placa ${placa}` : `el chasis ${numeroChasis}`
      return `La unidad ${repetida.vehiculo.codigo} ya tiene registrada ${campo}.`
    }
  }

  const datos = {
    placa,
    marca: t.marca,
    modelo: t.modelo,
    anio,
    color: t.color,
    numeroChasis,
    numeroMotor,
    combustible,
    cilindrada: t.cilindrada,
    kilometraje,
    tarjetaCirculacion: t.tarjetaCirculacion,
    aseguradora: t.aseguradora,
    numeroPoliza: t.numeroPoliza,
    vencimientoSeguro,
    fechaAdquisicion,
    observaciones: t.observaciones,
  }

  try {
    await prisma.fichaVehiculo.upsert({
      where: { vehiculoId },
      create: { vehiculoId, ...datos },
      update: datos,
    })
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return 'La placa o el número de chasis ya están registrados en otra unidad.'
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      return 'Este vehículo ya no existe.'
    }
    console.error(error)
    return 'Ocurrió un error inesperado al guardar la ficha del vehículo.'
  }

  revalidatePath('/tableros/vehiculos')
  return null
}
