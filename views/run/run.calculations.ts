export const computeRunDistance = ({
    hasStarted,
    initialDistanceKm,
    speedKmh,
    elapsedSeconds,
    distanceOffsetKm,
    distanceAnchorElapsedSeconds,
}: {
    hasStarted: boolean;
    initialDistanceKm: number;
    speedKmh: number;
    elapsedSeconds: number;
    distanceOffsetKm: number;
    distanceAnchorElapsedSeconds: number;
}): number => {
    if (!hasStarted) {
        return initialDistanceKm;
    }

    if (speedKmh == null || speedKmh <= 0) {
        return distanceOffsetKm;
    }

    const elapsedSinceAnchor = Math.max(
        0,
        elapsedSeconds - distanceAnchorElapsedSeconds
    );
    return distanceOffsetKm + (speedKmh * elapsedSinceAnchor) / 3600;
};

export type DistanceUnit = "KM" | "MI";

const KM_PER_MILE = 1.609344;

const kmPerUnit = (unit: DistanceUnit) => (unit === "MI" ? KM_PER_MILE : 1);

export const formatRunSpeed = (speedKmh: number, unit: DistanceUnit) =>
    (speedKmh / kmPerUnit(unit)).toFixed(1);

export const adjustRunSpeedKmh = (
    speedKmh: number,
    unit: DistanceUnit,
    delta: number
) => {
    const factor = kmPerUnit(unit);
    const tenths = Math.round((speedKmh / factor) * 10);
    const nextTenths = Math.max(1, tenths + Math.round(delta * 10));
    return (nextTenths / 10) * factor;
};

export const formatRunDistance = (distanceKm: number, unit: DistanceUnit) =>
    (distanceKm / kmPerUnit(unit)).toFixed(2);

export const formatRunPace = (speedKmh: number, unit: DistanceUnit) => {
    if (speedKmh <= 0 || !Number.isFinite(speedKmh)) {
        return "—";
    }

    const totalSeconds = Math.round((3600 * kmPerUnit(unit)) / speedKmh);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
};
