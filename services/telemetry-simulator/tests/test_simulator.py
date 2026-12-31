import datetime as dt
from itertools import islice

import pytest

from simulator import SCENARIOS, reading, schedule

START = dt.datetime(2026, 1, 1, tzinfo=dt.UTC)


@pytest.mark.parametrize("scenario", SCENARIOS)
def test_same_input_gives_the_same_reading(scenario):
    assert reading(scenario, 90, 1, START) == reading(scenario, 90, 1, START)
    assert reading(scenario, 90, 1, START) != reading(scenario, 90, 1, START, seed=7)


def test_wear_raises_vibration_and_temperature():
    normal, worn = (reading(s, 1200, 1, START) for s in ("normal", "bearing-wear"))
    assert worn["vibration"] > normal["vibration"] + 5
    assert worn["temperature"] > normal["temperature"] + 20


def test_dropout_leaves_a_gap():
    ticks = [t for t, _ in islice(schedule("dropout"), 80)]
    assert ticks == [*range(40), *range(60, 100)]


def test_out_of_order_sends_every_reading_once_but_late():
    sent = [i for _, i in islice(schedule("out-of-order"), 100)]
    assert sent != sorted(sent)
    assert sorted(sent) == list(range(100))
    assert sent[7:10] == [8, 9, 7]
