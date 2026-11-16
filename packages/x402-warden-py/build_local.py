"""Build a standard wheel with inherited ACLs in the managed Windows sandbox."""
import os

mkdir = os.mkdir


def inherited_mkdir(path, mode=0o777, **kwargs):
    return mkdir(path, 0o777 if mode == 0o700 else mode, **kwargs)


os.mkdir = inherited_mkdir
from setuptools.build_meta import build_wheel

build_wheel("dist")
