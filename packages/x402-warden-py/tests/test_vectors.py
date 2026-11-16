"""The CLI must account for the entire fixture set, including failures."""
import json
from pathlib import Path
import shutil

import pytest

from x402_warden.vectors import run


@pytest.fixture
def vectors(tmp_path):
    source = Path(__file__).resolve().parents[3] / "spec/policy/vectors"
    for path in source.glob("*.json"):
        shutil.copyfile(path, tmp_path / path.name)
    return tmp_path


def test_unknown_vector_file_fails_explicitly(vectors):
    (vectors / "future.json").write_text('[{"expected": null}]', encoding="utf-8")
    with pytest.raises(ValueError, match=r"future.json.*1.*unsupported"):
        run(vectors)


def test_missing_vector_file_fails_explicitly(vectors):
    (vectors / "digests.json").unlink()
    with pytest.raises(ValueError, match="digests.json.*missing"):
        run(vectors)


@pytest.mark.parametrize("contents", ["{}", "[]"])
def test_invalid_vector_collection_fails(vectors, contents):
    (vectors / "digests.json").write_text(contents, encoding="utf-8")
    with pytest.raises(ValueError, match="digests.json.*nonempty array"):
        run(vectors)


def test_failures_do_not_stop_later_entries_or_files(vectors):
    for filename in ("decisions.json", "quote-ids.json"):
        path = vectors / filename
        entries = json.loads(path.read_text(encoding="utf-8"))
        entries[0]["expected"] = "deliberate mismatch"
        entries[-1].pop("expected")
        path.write_text(json.dumps(entries), encoding="utf-8")
    with pytest.raises(AssertionError) as failure:
        run(vectors)
    message = str(failure.value)
    total = sum(len(json.loads(p.read_text(encoding="utf-8"))) for p in vectors.glob("*.json"))
    assert f"{total - 4}/{total}" in message
    assert message.count("deliberate mismatch") == 2
    assert message.count("KeyError") == 2
