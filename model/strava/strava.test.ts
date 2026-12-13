import { getItemAsync } from "expo-secure-store";
import { logStravaWorkout } from "./strava";

jest.mock("expo-constants", () => ({
    expoConfig: {
        extra: {
            stravaClientId: "test-client",
            stravaClientSecret: "test-secret",
        },
    },
}));

jest.mock("expo-secure-store", () => ({
    getItemAsync: jest.fn(),
}));

afterEach(() => {
    jest.restoreAllMocks();
});

it.each([
    [-300, "2026-12-12T18:14:45+05:00"],
    [210, "2026-12-12T09:44:45-03:30"],
    [0, "2026-12-12T13:14:45+00:00"],
])(
    "uploads the recorded start with timezone offset %s",
    async (offset, start) => {
        jest.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(offset);
        jest.spyOn(Date, "now").mockReturnValue(
            Date.parse("2026-12-13T09:00:00Z")
        );
        jest.mocked(getItemAsync).mockResolvedValue(
            JSON.stringify({
                accessToken: "test-token",
                expiresAt: Date.parse("2026-12-14T09:00:00Z") / 1000,
            })
        );
        const requests: { contentType: string; form: URLSearchParams }[] = [];
        jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
            requests.push({
                contentType:
                    new Headers(init?.headers).get("Content-Type") ?? "",
                form: new URLSearchParams(String(init?.body)),
            });
            return new Response(JSON.stringify({ id: 123 }), { status: 201 });
        });

        const activityId = await logStravaWorkout({
            id: "run",
            name: "Treadmill",
            type: "run",
            notes: "",
            exercises: [],
            metadata: {},
            startTimestamp: Date.parse("2026-12-12T13:14:45.534Z"),
            endTimestamp: Date.parse("2026-12-12T13:42:23.534Z"),
            distance: 5.0177,
        });

        expect(activityId).toBe("123");
        expect(requests).toHaveLength(1);
        expect(requests[0].contentType).toBe(
            "application/x-www-form-urlencoded"
        );
        expect(requests[0].form.get("start_date_local")).toBe(start);
        expect(requests[0].form.get("elapsed_time")).toBe("1658");
        expect(requests[0].form.get("distance")).toBe("5017.7");
    }
);
