#include <iostream>

#ifndef GREET_NUM
#define GREET_NUM 0
#endif

int main() {
  std::cout << "cmake:" << GREET_NUM << std::endl;
  return 0;
}
