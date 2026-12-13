export interface StravaConfig {
    clientId: string;
    clientSecret: string;
}

export interface StravaToken {
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
}
