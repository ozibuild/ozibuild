#include "defs.h"
#include "math.h"

#ifndef EXTRA_VAL
#define EXTRA_VAL 0
#endif

int scale(int x) {
  return x * FACTOR + EXTRA_VAL;
}
