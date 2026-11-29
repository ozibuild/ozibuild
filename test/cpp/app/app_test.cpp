#include <fstream>
#include <iostream>
#include <string>
#include "math.h"

int main() {
  std::ifstream in("fixture.txt");
  std::string token;
  in >> token;
  if (token != "PASS_TOKEN") {
    std::cerr << "unexpected token: " << token << std::endl;
    return 1;
  }
  if (scale(4) != 13) {
    std::cerr << "unexpected scale(4): " << scale(4) << std::endl;
    return 1;
  }
  std::cout << "test ok" << std::endl;
  return 0;
}
