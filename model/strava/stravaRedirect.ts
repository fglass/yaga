import Constants from "expo-constants";

export const getStravaRedirectUri = (): string => {
    const scheme = Constants.expoConfig?.extra?.stravaRedirectScheme ?? "yaga";
    return `${scheme}://com.expench.yaga/redirect`;
};

export const matchesStravaRedirect = (url: string, redirectUri: string): boolean =>
    url.split(/[?#]/, 1)[0] === redirectUri;
