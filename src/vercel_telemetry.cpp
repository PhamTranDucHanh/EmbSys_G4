#include "vercel_telemetry.h"

#include <ArduinoHttpClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>

#if __has_include("vercel_telemetry_secret.h")
#include "vercel_telemetry_secret.h"
#else
#define VERCEL_TELEMETRY_TOKEN ""
#endif

#ifndef VERCEL_TELEMETRY_HOST
#define VERCEL_TELEMETRY_HOST "embsys-g4.vercel.app"
#endif

#ifndef VERCEL_TELEMETRY_PATH
#define VERCEL_TELEMETRY_PATH "/api/telemetry"
#endif

#ifndef VERCEL_TELEMETRY_PERIOD_MS
#define VERCEL_TELEMETRY_PERIOD_MS 16000
#endif

namespace {
constexpr char authorization[] = "Bearer " VERCEL_TELEMETRY_TOKEN;
constexpr TickType_t defaultInterval = pdMS_TO_TICKS(VERCEL_TELEMETRY_PERIOD_MS);
constexpr time_t minimumTlsTime = 1700000000;
QueueHandle_t latestSample = nullptr;

int publish(WiFiClientSecure &connection, const SensorData &sample, TickType_t &interval) {
    StaticJsonDocument<128> body;
    body["temperature"] = sample.temperature;
    body["humidity"] = sample.humidity;
    body["smokeValue"] = sample.smoke;
    body["result"] = sample.status;
    char payload[128];
    const size_t length = serializeJson(body, payload);

    HttpClient request(connection, VERCEL_TELEMETRY_HOST, 443);
    request.connectionKeepAlive();
    request.setHttpResponseTimeout(5000);
    request.setTimeout(5000);
    request.beginRequest();
    const int result = request.post(VERCEL_TELEMETRY_PATH);
    if (result != HTTP_SUCCESS) {
        connection.stop();
        return result;
    }
    request.sendHeader("Authorization", authorization);
    request.sendHeader("X-Yolo-Pacing", "1");
    request.sendHeader("Content-Type", "application/json");
    request.sendHeader("Content-Length", static_cast<int>(length));
    request.beginBody();
    const auto written = request.write(reinterpret_cast<const uint8_t *>(payload), length);
    request.endRequest();
    if (written != length) {
        connection.stop();
        return HTTP_ERROR_CONNECTION_FAILED;
    }
    const int status = request.responseStatusCode();
    if (status == 200) {
        StaticJsonDocument<64> pacing;
        if (!deserializeJson(pacing, request.responseBody())) {
            const int intervalMs = pacing["intervalMs"] | 0;
            if (intervalMs == 5000 || intervalMs == 30000 || intervalMs == 60000) {
                interval = pdMS_TO_TICKS(intervalMs);
                return status;
            }
        }
        connection.stop();
        return HTTP_ERROR_INVALID_RESPONSE;
    }
    interval = defaultInterval;
    if (status != 204 || request.skipResponseHeaders() != HTTP_SUCCESS) connection.stop();
    return status;
}

void telemetryTask(void *) {
    WiFiClientSecure connection;
    connection.useBuiltinCACertBundle();
    connection.setHandshakeTimeout(8);
    connection.setConnectionTimeout(5000);

    bool ntpStarted = false;
    int lastStatus = 0;
    TickType_t interval = defaultInterval;
    TickType_t lastInterval = 0;
    for (;;) {
        if (WiFi.status() != WL_CONNECTED) {
            connection.stop();
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }
        if (time(nullptr) < minimumTlsTime) {
            if (!ntpStarted) {
                configTime(7 * 3600, 0, "pool.ntp.org", "time.google.com");
                ntpStarted = true;
            }
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }

        SensorData sample;
        if (xQueueReceive(latestSample, &sample, pdMS_TO_TICKS(1000)) == pdPASS) {
            TickType_t started = xTaskGetTickCount();
            const int status = publish(connection, sample, interval);
            if (status != lastStatus || interval != lastInterval) {
                Serial.printf("[VERCEL] Telemetry HTTP %d, interval %lu ms\n", status,
                              static_cast<unsigned long>(interval) * portTICK_PERIOD_MS);
                lastStatus = status;
                lastInterval = interval;
            }
            // Measure the interval from the start of each send, including HTTP time.
            if (!xTaskDelayUntil(&started, interval)) vTaskDelay(pdMS_TO_TICKS(50));
        }
    }
}
} // namespace

void startVercelTelemetry() {
    if (sizeof(VERCEL_TELEMETRY_TOKEN) == 1) {
        return;
    }
    latestSample = xQueueCreate(1, sizeof(SensorData));
    if (!latestSample) {
        Serial.println("[VERCEL] Failed to create telemetry queue");
        return;
    }
    if (xTaskCreate(telemetryTask, "Vercel Telemetry", 16 * 1024, nullptr, 1, nullptr) != pdPASS) {
        vQueueDelete(latestSample);
        latestSample = nullptr;
        Serial.println("[VERCEL] Failed to create telemetry task");
    }
}

void queueVercelTelemetry(const SensorData &sample) {
    if (latestSample) {
        xQueueOverwrite(latestSample, &sample);
    }
}
