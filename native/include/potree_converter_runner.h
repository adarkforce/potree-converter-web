#pragma once

#include <string>

#include "converter_utils.h"

namespace potree_converter {

int run(Options options, const std::string& executable_dir, bool enable_monitoring);

}
