window.startYoloCloudTelemetry = function (showSample) {
    const pollInterval = 5000;
    const maxSampleAge = 95000;
    let latestSample = null;
    let displayedTimestamp = null;
    let pollTimer;
    let polling = false;
    let nextHeartbeat = 0;

    async function pollCloud() {
        clearTimeout(pollTimer);
        if (polling || document.hidden) return;

        polling = true;
        const started = performance.now();
        try {
            const heartbeat = Date.now() >= nextHeartbeat;
            const path = heartbeat ? '/api/telemetry?watch=1' : '/api/telemetry';
            const response = await fetch(path, { signal: AbortSignal.timeout(6000) });
            if (response.ok) {
                const { sample } = await response.json();
                latestSample = sample;
                if (heartbeat) nextHeartbeat = Date.now() + 60000;
            }
        } catch {
            // Keep a recent sample visible during short network interruptions.
        } finally {
            polling = false;
            if (!document.hidden) {
                const delay = Math.max(500, pollInterval - (performance.now() - started));
                pollTimer = setTimeout(pollCloud, delay);
            }

            const freshSample = latestSample && Date.now() - latestSample.receivedAt < maxSampleAge
                ? latestSample
                : null;
            const timestamp = freshSample?.receivedAt ?? null;
            if (timestamp !== displayedTimestamp) {
                displayedTimestamp = timestamp;
                showSample(freshSample);
            }
        }
    }

    document.addEventListener('visibilitychange', pollCloud);
    pollCloud();
};
