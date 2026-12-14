// schema_dump: writes the metadata of every OrcaSlicer setting to config-schema.json, the file the
// web client generates its settings UI from. Usage: schema_dump [output file]; stdout without one.

// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "schema/ConfigSchema.hpp"

#include <boost/nowide/fstream.hpp>

#include <cstdlib>
#include <exception>
#include <iostream>
#include <string>

int main(int argc, char** argv)
{
    if (argc > 2 || (argc == 2 && (std::string(argv[1]) == "-h" || std::string(argv[1]) == "--help"))) {
        std::cerr << "Usage: schema_dump [output file]" << std::endl;
        return argc > 2 ? EXIT_FAILURE : EXIT_SUCCESS;
    }
    try {
        const std::string text = Slic3r::Web::config_schema().dump(1) + "\n";
        if (argc == 1) {
            std::cout << text;
            return EXIT_SUCCESS;
        }
        boost::nowide::ofstream out(argv[1], std::ios::binary);
        out << text;
        if (!out.flush()) {
            std::cerr << "schema_dump: cannot write " << argv[1] << std::endl;
            return EXIT_FAILURE;
        }
    } catch (const std::exception& ex) {
        std::cerr << "schema_dump: " << ex.what() << std::endl;
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
