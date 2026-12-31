"""Publishes simulated motor telemetry. The same scenario, seed and start always give the same readings.

Nothing here is measured. Readings carry the scenario name and the platform labels the whole channel "simulated".
"""

import argparse
import datetime as dt
import json
import math
import os
import random
import time
from collections.abc import Iterator

SCENARIOS = ("normal", "bearing-wear", "dropout", "out-of-order")


def reading(scenario: str, index: int, interval: float, start: dt.datetime, seed: int = 42) -> dict:
    """One reading, computed from its index alone, so any part of a run can be reproduced."""
    noise = random.Random(f"{seed}:{index}")
    seconds = index * interval
    load = 0.7 + 0.15 * math.sin(2 * math.pi * seconds / 240)
    # Wear grows over twenty minutes, then holds.
    wear = min(seconds / 1200, 1) if scenario == "bearing-wear" else 0
    return {
        "at": (start + dt.timedelta(seconds=seconds)).isoformat(timespec="milliseconds"),
        "sequence": index,
        "temperature": round(42 + 22 * load + 24 * wear + noise.gauss(0, 0.3), 2),
        "vibration": round(1.2 + 0.8 * load + 6.5 * wear**2 + abs(noise.gauss(0, 0.08)), 3),
        "rpm": round(1500 - 35 * load - 18 * wear + noise.gauss(0, 1.5), 1),
        "powerKw": round(11 * load * (1 + 0.08 * wear) + noise.gauss(0, 0.05), 3),
        "operatingHours": round(12480 + seconds / 3600, 4),
        "scenario": scenario,
    }


def schedule(scenario: str) -> Iterator[tuple[int, int]]:
    """Yields (tick, reading index) in sending order: what goes out late, and what never goes out."""
    tick = 0
    while True:
        if scenario == "dropout" and tick % 60 >= 40:
            pass  # The sensor is silent for the last third of every minute-long block.
        elif scenario == "out-of-order" and tick % 10 == 7:
            pass  # Held back, sent after the next two.
        else:
            yield tick, tick
            if scenario == "out-of-order" and tick % 10 == 9:
                yield tick, tick - 2
        tick += 1


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=SCENARIOS, default="normal")
    parser.add_argument("--asset", default="motor-ax-042")
    parser.add_argument("--interval", type=float, default=1.0, help="seconds between readings")
    parser.add_argument("--history", type=float, default=0, help="minutes of past readings to send first")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=1885)
    args = parser.parse_args()
    if args.interval <= 0 or args.history < 0:
        parser.error("interval must be positive and history must not be negative")

    import paho.mqtt.client as mqtt

    base = f"vanta/demo/plant-01/{args.asset}"
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"vanta-simulator-{args.asset}")
    client.username_pw_set("vanta-simulator", os.environ.get("VANTA_MQTT_SIMULATOR_PASSWORD", "local-dev-only"))
    client.will_set(f"{base}/status", "offline", qos=1, retain=True)

    def connected(client, _userdata, _flags, reason, _properties):
        print(f"broker: {reason}", flush=True)
        if not reason.is_failure:
            client.publish(f"{base}/status", "online", qos=1, retain=True)

    client.on_connect = connected
    client.connect(args.host, args.port)
    client.loop_start()
    start = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=args.history)
    try:
        for tick, index in schedule(args.scenario):
            due = start + dt.timedelta(seconds=tick * args.interval)
            time.sleep(max((due - dt.datetime.now(dt.UTC)).total_seconds(), 0))
            client.publish(f"{base}/telemetry", json.dumps(reading(args.scenario, index, args.interval, start, args.seed)), qos=1)
    except KeyboardInterrupt:
        client.publish(f"{base}/status", "offline", qos=1, retain=True).wait_for_publish(5)
    finally:
        client.disconnect()
        client.loop_stop()


if __name__ == "__main__":
    main()
