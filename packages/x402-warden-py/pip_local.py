"""Run pip with inherited directory ACLs (Python 3.15 Windows sandbox workaround)."""
import os
import runpy
import sys

mkdir = os.mkdir


def inherited_mkdir(path, mode=0o777, *, dir_fd=None):
    return mkdir(path, 0o777 if mode == 0o700 else mode, dir_fd=dir_fd)


os.mkdir = inherited_mkdir
runpy.run_module("pip", run_name="__main__")
