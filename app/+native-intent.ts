import {
    getStravaRedirectUri,
    matchesStravaRedirect,
} from "../model/strava/stravaRedirect";

export const redirectSystemPath = ({ path }: { path: string }): string | null =>
    matchesStravaRedirect(path, getStravaRedirectUri()) ? null : path;
