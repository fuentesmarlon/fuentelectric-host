-- Nuevo horario nocturno 18:00 – 06:00 (lo usa, por ejemplo, el grupo de liniero frío).
-- Solo agrega el valor; ningún turno ni trabajador cambia con esta migración.
ALTER TYPE "HorarioBase" ADD VALUE IF NOT EXISTS 'NOCTURNO_18_06' BEFORE 'NOCTURNO_19_07';
