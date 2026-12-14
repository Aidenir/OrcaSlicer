#include "http/StaticFiles.hpp"
#include "webui_test_utils.hpp"

#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <filesystem>
#include <optional>
#include <string>

using namespace Slic3r::Web;
namespace fs = std::filesystem;

namespace {

struct ClientTree
{
    webui_test::TempDir dir;
    StaticFiles         files{dir.path};

    ClientTree()
    {
        dir.write("index.html", "root");
        dir.write("app.js", "js");
        dir.write("assets/style.css", "css");
        dir.write("docs/index.html", "docs");
        dir.write("my file.txt", "spaced");
    }

    // The resolved path relative to the root, as a generic string; empty when nothing resolves.
    std::string resolve(const std::string& target) const
    {
        const std::optional<fs::path> file = files.resolve(target);
        return file ? file->lexically_relative(dir.path).generic_string() : std::string();
    }
};

} // namespace

TEST_CASE("The root and directories resolve to their index.html", "[StaticFiles]")
{
    ClientTree tree;
    CHECK(tree.resolve("/") == "index.html");
    CHECK(tree.resolve("/docs") == "docs/index.html");
    CHECK(tree.resolve("/docs/") == "docs/index.html");
}

TEST_CASE("Files resolve by their path, decoded and without the query", "[StaticFiles]")
{
    ClientTree tree;
    CHECK(tree.resolve("/app.js") == "app.js");
    CHECK(tree.resolve("/assets/style.css") == "assets/style.css");
    CHECK(tree.resolve("/app.js?v=3#top") == "app.js");
    CHECK(tree.resolve("/my%20file.txt") == "my file.txt");
    CHECK(tree.resolve("//assets/./style.css") == "assets/style.css");
}

TEST_CASE("A path without an extension that names no file is a client route", "[StaticFiles]")
{
    ClientTree tree;
    CHECK(tree.resolve("/prepare") == "index.html");
    CHECK(tree.resolve("/device/printer-1") == "index.html");
}

TEST_CASE("A missing asset does not resolve", "[StaticFiles]")
{
    ClientTree tree;
    CHECK(tree.resolve("/missing.js") == "");
    CHECK(tree.resolve("/assets/missing.css") == "");
}

TEST_CASE("Targets that could leave the root do not resolve", "[StaticFiles]")
{
    ClientTree tree;
    const std::string target = GENERATE("/../secret.txt", "/%2e%2e/secret.txt", "/docs/..%2F..%2Fsecret.txt", "/a\\..\\b.txt",
                                        "/C:/Windows/win.ini", "/app.js%00.html", "/bad%zzescape", "/trailing%2", "relative.js", "");
    INFO("target: " << target);
    CHECK_FALSE(tree.files.resolve(target).has_value());
}

TEST_CASE("Nothing resolves to an index.html that is not there", "[StaticFiles]")
{
    webui_test::TempDir empty;
    StaticFiles         files(empty.path);
    CHECK_FALSE(files.resolve("/").has_value());
    CHECK_FALSE(files.resolve("/prepare").has_value());
}

TEST_CASE("Percent-decoding turns escapes into bytes and refuses bad ones", "[StaticFiles]")
{
    CHECK(percent_decode("a%20b%2Fc") == std::optional<std::string>("a b/c"));
    CHECK(percent_decode("%C3%A9") == std::optional<std::string>("\xC3\xA9"));
    CHECK(percent_decode("plain") == std::optional<std::string>("plain"));
    CHECK_FALSE(percent_decode("%4").has_value());
    CHECK_FALSE(percent_decode("%g0").has_value());
    CHECK_FALSE(percent_decode("%00").has_value());
}

TEST_CASE("The content type follows the extension, in any case", "[StaticFiles]")
{
    CHECK(mime_type("index.html") == "text/html; charset=utf-8");
    CHECK(mime_type("app.JS") == "text/javascript; charset=utf-8");
    CHECK(mime_type("vgcode.wasm") == "application/wasm");
    CHECK(mime_type("icon.svg") == "image/svg+xml");
    CHECK(mime_type("model.3mf") == "application/octet-stream");
    CHECK(mime_type("no_extension") == "application/octet-stream");
}
