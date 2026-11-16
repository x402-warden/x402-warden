"""Recursive immutability for SDK dataclasses/models and JSON containers."""
from dataclasses import fields, is_dataclass
import threading


def _deny(*args, **kwargs):
    raise TypeError("approved payment context is immutable")


class FrozenDict(dict):
    __setitem__ = __delitem__ = clear = pop = popitem = setdefault = update = __ior__ = _deny

    def __deepcopy__(self, memo):
        from copy import deepcopy
        return {deepcopy(k, memo): deepcopy(v, memo) for k, v in self.items()}


class FrozenList(list):
    __setitem__ = __delitem__ = append = clear = extend = insert = pop = remove = reverse = sort = __iadd__ = __imul__ = _deny

    def __deepcopy__(self, memo):
        from copy import deepcopy
        return [deepcopy(v, memo) for v in self]


_classes = {}
_lock = threading.RLock()


def freeze(value):
    if isinstance(value, (FrozenDict, FrozenList)):
        return value
    if isinstance(value, dict):
        return FrozenDict({k: freeze(v) for k, v in value.items()})
    if isinstance(value, list):
        return FrozenList(freeze(v) for v in value)
    names = None
    if hasattr(type(value), "model_fields"):
        names = list(type(value).model_fields)
    elif is_dataclass(value) and not isinstance(value, type):
        names = [f.name for f in fields(value)]
    if names is not None:
        with _lock:
            base = type(value)
            if base not in _classes.values():
                frozen = _classes.get(base)
                if frozen is None:
                    frozen = type("WardenFrozen" + base.__name__, (base,), {"__slots__": (), "__setattr__": _deny, "__delattr__": _deny})
                    _classes[base] = frozen
                for name in names:
                    object.__setattr__(value, name, freeze(getattr(value, name)))
                object.__setattr__(value, "__class__", frozen)
    return value
