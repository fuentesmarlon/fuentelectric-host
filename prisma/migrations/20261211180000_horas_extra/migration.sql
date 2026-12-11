-- Horas extra sueltas (ej. 2 h por un trabajo urgente al salir del turno): tabla nueva
-- "HoraExtra" unida a Trabajador, Vehiculo y Area por llaves foráneas (SET NULL al borrar,
-- se conservan los nombres copiados). Solo crea objetos nuevos; no cambia datos existentes.
-- CreateTable
CREATE TABLE "HoraExtra" (
    "id" TEXT NOT NULL,
    "asignadoId" TEXT,
    "asignadoNombre" TEXT NOT NULL,
    "fecha" TIMESTAMP(3) NOT NULL,
    "minutos" INTEGER NOT NULL,
    "horaInicio" TEXT,
    "vehiculoId" TEXT,
    "vehiculoCodigo" TEXT,
    "areaId" TEXT,
    "areaNombre" TEXT,
    "motivo" TEXT NOT NULL,
    "registradoPor" TEXT NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HoraExtra_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HoraExtra_fecha_idx" ON "HoraExtra"("fecha");

-- CreateIndex
CREATE INDEX "HoraExtra_asignadoId_fecha_idx" ON "HoraExtra"("asignadoId", "fecha");

-- AddForeignKey
ALTER TABLE "HoraExtra" ADD CONSTRAINT "HoraExtra_asignadoId_fkey" FOREIGN KEY ("asignadoId") REFERENCES "Trabajador"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HoraExtra" ADD CONSTRAINT "HoraExtra_vehiculoId_fkey" FOREIGN KEY ("vehiculoId") REFERENCES "Vehiculo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HoraExtra" ADD CONSTRAINT "HoraExtra_areaId_fkey" FOREIGN KEY ("areaId") REFERENCES "Area"("id") ON DELETE SET NULL ON UPDATE CASCADE;

