#include "fmt.h"
#include "math.h"

std::string format_scaled(int x) {
  return "res=" + std::to_string(scale(x));
}
