-- Ficha técnica de vehículos: tabla aparte unida a "Vehiculo" por "vehiculoId"
-- (llave foránea única: una ficha por unidad). Solo crea objetos nuevos; no cambia
-- ni borra datos existentes. Las unidades actuales quedan sin ficha hasta que se llene.

-- Tipo de combustible
CREATE TYPE "TipoCombustible" AS ENUM ('GASOLINA', 'DIESEL', 'HIBRIDO', 'ELECTRICO', 'OTRO');

-- Tabla de fichas
CREATE TABLE "FichaVehiculo" (
    "id" TEXT NOT NULL,
    "vehiculoId" TEXT NOT NULL,
    "placa" TEXT,
    "marca" TEXT,
    "modelo" TEXT,
    "anio" INTEGER,
    "color" TEXT,
    "numeroChasis" TEXT,
    "numeroMotor" TEXT,
    "combustible" "TipoCombustible",
    "cilindrada" TEXT,
    "kilometraje" INTEGER,
    "tarjetaCirculacion" TEXT,
    "aseguradora" TEXT,
    "numeroPoliza" TEXT,
    "vencimientoSeguro" DATE,
    "fechaAdquisicion" DATE,
    "observaciones" TEXT,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FichaVehiculo_pkey" PRIMARY KEY ("id")
);

-- Una ficha por vehículo; placa y chasis no se repiten
CREATE UNIQUE INDEX "FichaVehiculo_vehiculoId_key" ON "FichaVehiculo"("vehiculoId");
CREATE UNIQUE INDEX "FichaVehiculo_placa_key" ON "FichaVehiculo"("placa");
CREATE UNIQUE INDEX "FichaVehiculo_numeroChasis_key" ON "FichaVehiculo"("numeroChasis");

-- Llave foránea hacia Vehiculo
ALTER TABLE "FichaVehiculo" ADD CONSTRAINT "FichaVehiculo_vehiculoId_fkey"
    FOREIGN KEY ("vehiculoId") REFERENCES "Vehiculo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
