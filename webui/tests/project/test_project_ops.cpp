#include "project_test_utils.hpp"
#include "project/ObjectOps.hpp"
#include "project/PlateLayout.hpp"
#include "project/ProjectOps.hpp"

#include "libslic3r/Model.hpp"
#include "libslic3r/PrintConfig.hpp"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <cmath>
#include <cstdint>
#include <string>

using namespace Slic3r;
using namespace project_test;
using Catch::Approx;
using nlohmann::json;
using OpStatus = Web::ProjectService::OpStatus;

namespace {

// Applies an op given as the JSON a client posts.
OpStatus apply(Server& server, const std::string& id, const json& body)
{
    std::string error;
    const auto  op = Web::parse_op(body, error);
    INFO(body.dump() << ": " << error);
    REQUIRE(op);
    const OpStatus status = server.projects.apply(id, *op, error);
    INFO(error);
    return status;
}

json scene(Server& server, const std::string& id) { return *server.projects.scene(id); }

const json& bbox(const json& scene, size_t object, size_t instance = 0) { return scene["objects"][object]["instances"][instance]["bbox"]; }

double centre(const json& box, int axis) { return (box["min"][axis].get<double>() + box["max"][axis].get<double>()) / 2.; }
double size(const json& box, int axis) { return box["max"][axis].get<double>() - box["min"][axis].get<double>(); }

bool apart(const json& a, const json& b)
{
    return a["max"][0].get<double>() <= b["min"][0].get<double>() || b["max"][0].get<double>() <= a["min"][0].get<double>() ||
           a["max"][1].get<double>() <= b["min"][1].get<double>() || b["max"][1].get<double>() <= a["min"][1].get<double>();
}

// The determinant of the upper 3×3 of a column-major 4×4 matrix.
double determinant(const json& m)
{
    const auto a = [&m](int row, int col) { return m[col * 4 + row].get<double>(); };
    return a(0, 0) * (a(1, 1) * a(2, 2) - a(1, 2) * a(2, 1)) - a(0, 1) * (a(1, 0) * a(2, 2) - a(1, 2) * a(2, 0)) +
           a(0, 2) * (a(1, 0) * a(2, 1) - a(1, 1) * a(2, 0));
}

} // namespace

TEST_CASE("Ops are parsed from the JSON a client posts, and malformed ones refused", "[ProjectOps]")
{
    std::string error;
    CHECK(Web::parse_op(json{{"op", "object.delete"}, {"objects", {2, 0, 2}}}, error));
    CHECK(std::get<Web::DeleteObjects>(*Web::parse_op(json{{"op", "object.delete"}, {"objects", {2, 0, 2}}}, error)).objects ==
          std::vector<size_t>{0, 2});
    const auto clone = Web::parse_op(json{{"op", "object.clone"}, {"objects", {0}}, {"count", 3}}, error);
    REQUIRE(clone);
    CHECK(std::get<Web::CloneObjects>(*clone).count == 3);
    CHECK(std::get<Web::CloneObjects>(*clone).arrange);
    CHECK(std::get<Web::MirrorObjects>(*Web::parse_op(json{{"op", "object.mirror"}, {"objects", {0}}, {"axis", "y"}}, error)).axis == 1);
    CHECK_FALSE(std::get<Web::ArrangeObjects>(*Web::parse_op(json{{"op", "plate.arrange"}}, error)).plate);

    for (const json& bad : {json::array(), json{{"op", "object.explode"}}, json{{"op", "object.delete"}},
                            json{{"op", "object.delete"}, {"objects", {-1}}}, json{{"op", "object.mirror"}, {"objects", {0}}, {"axis", "w"}},
                            json{{"op", "instance.transform"}, {"object", 0}}, json{{"op", "instance.transform"}, {"object", 0}, {"scale", {1, 2}}},
                            json{{"op", "object.move_to_plate"}, {"objects", {0}}}}) {
        error.clear();
        INFO(bad.dump());
        CHECK_FALSE(Web::parse_op(bad, error));
        CHECK_FALSE(error.empty());
    }
}

TEST_CASE("Deleting objects removes each named one; a bad index changes nothing", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    REQUIRE(server.projects.import_file(id, "2x20x10.obj", test_model("2x20x10.obj"), error));
    const uint64_t revision = *server.projects.revision(id);

    CHECK(apply(server, id, {{"op", "object.delete"}, {"objects", {0, 5}}}) == OpStatus::Refused);
    CHECK(*server.projects.revision(id) == revision);
    CHECK(scene(server, id)["objects"].size() == 3);

    CHECK(apply(server, id, {{"op", "object.delete"}, {"objects", {2, 0}}}) == OpStatus::Changed);
    const json after = scene(server, id);
    REQUIRE(after["objects"].size() == 1);
    CHECK(after["objects"][0]["name"] == "pyramid.obj");
    CHECK(after["revision"].get<uint64_t>() == revision + 1);
}

TEST_CASE("Clone adds copies that share the mesh and, arranged, do not overlap", "[ProjectOps]")
{
    Server            server;
    const std::string id     = server.import("20mm_cube.obj");
    const json        before = scene(server, id);

    CHECK(apply(server, id, {{"op", "object.clone"}, {"objects", {0}}, {"count", 2}}) == OpStatus::Changed);
    json after = scene(server, id);
    REQUIRE(after["objects"].size() == 3);
    CHECK(after["revision"].get<uint64_t>() > before["revision"].get<uint64_t>());
    for (size_t o = 0; o < 3; ++o) {
        CHECK(after["objects"][o]["volumes"][0]["mesh"] == before["objects"][0]["volumes"][0]["mesh"]);
        CHECK(after["objects"][o]["instances"][0]["plate"] == 0);
        CHECK(after["objects"][o]["instances"][0]["inside"] == true);
        CHECK(size(bbox(after, o), 2) == Approx(20.));
    }
    CHECK(apart(bbox(after, 0), bbox(after, 1)));
    CHECK(apart(bbox(after, 0), bbox(after, 2)));
    CHECK(apart(bbox(after, 1), bbox(after, 2)));

    // Without arranging, the copy goes to the free cell nearest the object, beside it.
    CHECK(apply(server, id, {{"op", "object.clone"}, {"objects", {0}}, {"arrange", false}}) == OpStatus::Changed);
    after = scene(server, id);
    REQUIRE(after["objects"].size() == 4);
    CHECK(apart(bbox(after, 0), bbox(after, 3)));
    CHECK(after["objects"][3]["instances"][0]["plate"] == 0);

    CHECK(apply(server, id, {{"op", "object.clone"}, {"objects", {0}}, {"count", 0}}) == OpStatus::Refused);
}

TEST_CASE("Center puts the objects over the middle of their plate", "[ProjectOps]")
{
    Server                 server;
    const std::string      id     = server.import("20mm_cube.obj");
    const Web::PlateLayout layout = Web::plate_layout(server.presets.full_config(), 1);
    const Vec2d            middle = layout.center(0);

    CHECK(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"position", {middle.x() - 30., middle.y() + 20., 10.}}}) ==
          OpStatus::Changed);
    CHECK(centre(bbox(scene(server, id), 0), 0) == Approx(middle.x() - 30.));

    CHECK(apply(server, id, {{"op", "object.center"}, {"objects", {0}}}) == OpStatus::Changed);
    const json after = scene(server, id);
    CHECK(centre(bbox(after, 0), 0) == Approx(middle.x()));
    CHECK(centre(bbox(after, 0), 1) == Approx(middle.y()));
    CHECK(bbox(after, 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));

    // Centred already: nothing to do, and no new revision.
    CHECK(apply(server, id, {{"op", "object.center"}, {"objects", {0}}}) == OpStatus::Unchanged);
    CHECK(scene(server, id)["revision"] == after["revision"]);
}

TEST_CASE("Moving an object settles it on the bed unless it sinks; Drop lifts a sunk one", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    const json        at = scene(server, id)["objects"][0]["instances"][0]["transform"];
    const double      x = at[12].get<double>(), y = at[13].get<double>();

    // Lifted, it drops back, as the desktop's objects do.
    apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"position", {x, y, 40.}}});
    CHECK(bbox(scene(server, id), 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));
    CHECK(apply(server, id, {{"op", "object.drop"}, {"objects", {0}}}) == OpStatus::Unchanged);

    // Sunk 5 mm into the bed, it stays there until dropped.
    apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"position", {x, y, 5.}}});
    CHECK(bbox(scene(server, id), 0)["min"][2].get<double>() == Approx(-5.));
    CHECK(apply(server, id, {{"op", "object.drop"}, {"objects", {0}}}) == OpStatus::Changed);
    CHECK(bbox(scene(server, id), 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));
}

TEST_CASE("Mirror flips each instance about its centre and keeps it on the bed", "[ProjectOps]")
{
    Server            server;
    const std::string id     = server.import("pyramid.obj");
    const json        before = scene(server, id);

    for (const char* axis : {"x", "z"}) {
        INFO(axis);
        const json was = scene(server, id);
        CHECK(apply(server, id, {{"op", "object.mirror"}, {"objects", {0}}, {"axis", axis}}) == OpStatus::Changed);
        const json now = scene(server, id);
        CHECK(determinant(now["objects"][0]["instances"][0]["transform"]) ==
              Approx(-determinant(was["objects"][0]["instances"][0]["transform"])));
        CHECK(centre(bbox(now, 0), 0) == Approx(centre(bbox(was, 0), 0)));
        CHECK(centre(bbox(now, 0), 1) == Approx(centre(bbox(was, 0), 1)));
        CHECK(size(bbox(now, 0), 2) == Approx(size(bbox(was, 0), 2)));
        CHECK(bbox(now, 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));
    }
}

TEST_CASE("Setting an instance's rotation and scale transforms it and keeps it on the bed", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("2x20x10.obj");
    const json        was = bbox(scene(server, id), 0);
    REQUIRE(size(was, 2) == Approx(10.));

    CHECK(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"rotation", {90., 0., 0.}}}) == OpStatus::Changed);
    json box = bbox(scene(server, id), 0);
    CHECK(size(box, 2) == Approx(size(was, 1)));
    CHECK(size(box, 1) == Approx(size(was, 2)));
    CHECK(box["min"][2].get<double>() == Approx(0.).margin(1e-6));

    CHECK(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"rotation", {0., 0., 0.}}, {"scale", {2., 2., 2.}}}) ==
          OpStatus::Changed);
    box = bbox(scene(server, id), 0);
    CHECK(size(box, 0) == Approx(2. * size(was, 0)));
    CHECK(size(box, 2) == Approx(2. * size(was, 2)));
    CHECK(box["min"][2].get<double>() == Approx(0.).margin(1e-6));

    CHECK(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"scale", {0., 1., 1.}}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"instance", 1}, {"scale", {1., 1., 1.}}}) == OpStatus::Refused);
}

TEST_CASE("Objects move to another plate, a new one included, and keep their place on it", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    const json before = scene(server, id);
    REQUIRE(before["plates"].size() == 1);

    CHECK(apply(server, id, {{"op", "object.move_to_plate"}, {"objects", {1}}, {"to", 2}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.move_to_plate"}, {"objects", {1}}, {"to", 1}}) == OpStatus::Changed);
    const json after = scene(server, id);
    REQUIRE(after["plates"].size() == 2);
    const json& offset = after["plates"][1]["offset"];
    CHECK(after["objects"][0]["instances"][0]["plate"] == 0);
    CHECK(after["objects"][1]["instances"][0]["plate"] == 1);
    CHECK(after["objects"][1]["instances"][0]["inside"] == true);
    CHECK(centre(bbox(after, 1), 0) == Approx(centre(bbox(before, 1), 0) + offset[0].get<double>()));
    CHECK(centre(bbox(after, 1), 1) == Approx(centre(bbox(before, 1), 1) + offset[1].get<double>()));
    CHECK(apply(server, id, {{"op", "object.move_to_plate"}, {"objects", {1}}, {"to", 1}}) == OpStatus::Unchanged);
}

TEST_CASE("Arranging one plate leaves the objects of the others where they are", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    REQUIRE(apply(server, id, {{"op", "object.move_to_plate"}, {"objects", {1}}, {"to", 1}}) == OpStatus::Changed);
    // The cube in a corner of plate 1, and a copy of it beside it.
    const Web::PlateLayout layout = Web::plate_layout(server.presets.full_config(), 2);
    const Vec2d            corner = layout.box.min + Vec2d(15., 15.);
    apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"position", {corner.x(), corner.y(), 10.}}});
    apply(server, id, {{"op", "object.clone"}, {"objects", {0}}, {"arrange", false}});
    const json before = scene(server, id);
    REQUIRE(before["objects"].size() == 3);

    CHECK(apply(server, id, {{"op", "plate.arrange"}, {"plate", 2}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "plate.arrange"}, {"plate", 0}}) == OpStatus::Changed);
    const json after = scene(server, id);
    CHECK(after["plates"].size() == 2);
    CHECK(bbox(after, 1) == bbox(before, 1));
    for (size_t o : {size_t(0), size_t(2)}) {
        CHECK(after["objects"][o]["instances"][0]["plate"] == 0);
        CHECK(after["objects"][o]["instances"][0]["inside"] == true);
    }
    CHECK(apart(bbox(after, 0), bbox(after, 2)));
    CHECK(bbox(after, 0) != bbox(before, 0));

    // Arranging all keeps both plates, though one would hold every object.
    CHECK(apply(server, id, {{"op", "plate.arrange"}}) == OpStatus::Changed);
    CHECK(scene(server, id)["plates"].size() == 2);
}

TEST_CASE("New ops are parsed, and malformed ones refused", "[ProjectOps]")
{
    std::string error;
    CHECK(std::get<Web::OrientObjects>(*Web::parse_op(json{{"op", "plate.orient"}}, error)).all);
    CHECK(*std::get<Web::OrientObjects>(*Web::parse_op(json{{"op", "plate.orient"}, {"plate", 1}}, error)).plate == 1);
    CHECK(std::get<Web::SetInstances>(*Web::parse_op(json{{"op", "object.set_instances"}, {"object", 0}, {"count", 3}}, error)).count == 3);
    CHECK(*std::get<Web::SplitObject>(*Web::parse_op(json{{"op", "object.split"}, {"object", 0}, {"keep_z", true}}, error)).keep_z);
    CHECK_FALSE(std::get<Web::SetPrintable>(*Web::parse_op(json{{"op", "object.printable"}, {"objects", {0}}, {"printable", false}}, error)).printable);
    CHECK(std::get<Web::RenameObject>(*Web::parse_op(json{{"op", "object.rename"}, {"object", 0}, {"name", "A"}}, error)).name == "A");
    CHECK(Web::parse_op(json{{"op", "plate.add"}}, error));
    for (const json& bad : {json{{"op", "object.set_instances"}, {"object", 0}}, json{{"op", "object.split"}, {"object", 0}, {"keep_z", 1}},
                            json{{"op", "object.printable"}, {"objects", {0}}}, json{{"op", "object.auto_drop"}, {"objects", {0}}, {"auto_drop", "yes"}},
                            json{{"op", "object.rename"}, {"object", 0}}, json{{"op", "plate.delete"}},
                            json{{"op", "plate.rename"}, {"plate", 0}}}) {
        error.clear();
        INFO(bad.dump());
        CHECK_FALSE(Web::parse_op(bad, error));
        CHECK_FALSE(error.empty());
    }
}

TEST_CASE("Setting the number of instances adds copies beside the last one, removes the last, or the object at none", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    CHECK(apply(server, id, {{"op", "object.set_instances"}, {"object", 0}, {"count", 3}}) == OpStatus::Changed);
    json after = scene(server, id);
    REQUIRE(after["objects"][0]["instances"].size() == 3);
    // Each copy steps along X and Y from the one before.
    CHECK(centre(bbox(after, 0, 1), 0) > centre(bbox(after, 0, 0), 0));
    CHECK(centre(bbox(after, 0, 2), 1) > centre(bbox(after, 0, 1), 1));
    CHECK(apply(server, id, {{"op", "object.set_instances"}, {"object", 0}, {"count", 3}}) == OpStatus::Unchanged);
    CHECK(apply(server, id, {{"op", "object.set_instances"}, {"object", 0}, {"count", 1001}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.set_instances"}, {"object", 0}, {"count", 1}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["instances"].size() == 1);

    // Copies are added only while every instance is printable.
    CHECK(apply(server, id, {{"op", "object.printable"}, {"objects", {0}}, {"printable", false}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["instances"][0]["printable"] == false);
    CHECK(apply(server, id, {{"op", "object.set_instances"}, {"object", 0}, {"count", 2}}) == OpStatus::Refused);

    CHECK(apply(server, id, {{"op", "object.set_instances"}, {"object", 0}, {"count", 0}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"].empty());
}

TEST_CASE("Split to objects makes one object per shell; a single shell is refused", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("two_hollow_squares.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "20mm_cube.obj", test_model("20mm_cube.obj"), error));
    json before = scene(server, id);
    REQUIRE(before["objects"].size() == 2);
    CHECK(before["objects"][0]["splittable"] == true);
    CHECK(before["objects"][1]["splittable"] == false);

    CHECK(apply(server, id, {{"op", "object.split"}, {"object", 1}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.split"}, {"object", 0}}) == OpStatus::Changed);
    const json after = scene(server, id);
    // The object goes, its pieces come last.
    REQUIRE(after["objects"].size() == 3);
    CHECK(after["objects"][0]["name"] == before["objects"][1]["name"]);
    CHECK(apart(bbox(after, 1), bbox(after, 2)));
    for (size_t o : {size_t(1), size_t(2)})
        CHECK(bbox(after, o)["min"][2].get<double>() == Approx(0.).margin(1e-6));
}

TEST_CASE("Split to parts makes one part per shell of the object, which stays where it is", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("two_hollow_squares.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "20mm_cube.obj", test_model("20mm_cube.obj"), error));
    const json before = scene(server, id);
    CHECK(before["objects"][0]["parts_splittable"] == true);
    CHECK(before["objects"][0]["volumes"][0]["splittable"] == true);
    CHECK(before["objects"][1]["parts_splittable"] == false);

    CHECK(apply(server, id, {{"op", "object.split_to_parts"}, {"object", 1}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.split_to_parts"}, {"object", 0}, {"volume", 1}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.split_to_parts"}, {"object", 0}}) == OpStatus::Changed);
    const json after = scene(server, id);
    CHECK(after["undo"] == "Split to parts");
    REQUIRE(after["objects"].size() == 2);
    const json& parts = after["objects"][0]["volumes"];
    REQUIRE(parts.size() == 2);
    for (const json& part : parts) {
        CHECK(part["type"] == "part");
        CHECK(part["splittable"] == false);
        CHECK(!part["mesh"].get<std::string>().empty());
    }
    CHECK(after["objects"][0]["parts_splittable"] == false);
    // The object as a whole has not moved.
    CHECK(bbox(after, 0) == bbox(before, 0));
    // Each part, now one shell, does not split again.
    CHECK(apply(server, id, {{"op", "object.split_to_parts"}, {"object", 0}, {"volume", 0}}) == OpStatus::Refused);
}

TEST_CASE("Align and Distribute move the objects' boxes as the desktop's Align/Distribute menu does", "[ProjectOps]")
{
    Server                 server;
    const std::string      id     = server.import("20mm_cube.obj");
    std::string            error;
    REQUIRE(server.projects.import_file(id, "20mm_cube.obj", test_model("20mm_cube.obj"), error));
    REQUIRE(server.projects.import_file(id, "20mm_cube.obj", test_model("20mm_cube.obj"), error));
    const Web::PlateLayout layout = Web::plate_layout(server.presets.full_config(), 1);
    const Vec2d            middle = layout.center(0);
    // Three cubes, 20 mm wide, at x - 40, x + 10 and x + 50, at different depths.
    const double xs[] = {middle.x() - 40., middle.x() + 10., middle.x() + 50.};
    const double ys[] = {middle.y() - 30., middle.y(), middle.y() + 25.};
    for (int o = 0; o < 3; ++o)
        REQUIRE(apply(server, id, {{"op", "instance.transform"}, {"object", o}, {"position", {xs[o], ys[o], 10.}}}) == OpStatus::Changed);
    auto at = [&](int o, int axis) { return centre(bbox(scene(server, id), o), axis); };

    // One object has nothing to align with, but aligns to its plate.
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0}}, {"type", "x_min"}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0, 1}}, {"type", "distribute_x"}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0}}, {"type", "x_min"}, {"to_plate", true}}) == OpStatus::Changed);
    CHECK(scene(server, id)["undo"] == "align to parent node Align X Min");
    CHECK(bbox(scene(server, id), 0)["min"][0].get<double>() == Approx(layout.box.min.x() + 0.1));
    REQUIRE(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"position", {xs[0], ys[0], 10.}}}) == OpStatus::Changed);

    // Distribute evens out the middle one's centre between the outer two.
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0, 1, 2}}, {"type", "distribute_x"}}) == OpStatus::Changed);
    CHECK(scene(server, id)["undo"] == "Distribute X");
    CHECK(at(0, 0) == Approx(xs[0]));
    CHECK(at(1, 0) == Approx(middle.x() + 5.));
    CHECK(at(2, 0) == Approx(xs[2]));
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0, 1, 2}}, {"type", "distribute_x"}}) == OpStatus::Unchanged);

    // Align back lines the back faces up with the backmost; the centre aligns to the selection's centre.
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0, 1}}, {"type", "y_max"}}) == OpStatus::Changed);
    CHECK(scene(server, id)["undo"] == "Align Y Max");
    CHECK(at(0, 1) == Approx(ys[1]));
    CHECK(at(1, 1) == Approx(ys[1]));
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {1, 2}}, {"type", "x_center"}}) == OpStatus::Changed);
    CHECK(scene(server, id)["undo"] == "Align Objects CenterX");
    CHECK(at(1, 0) == Approx(at(2, 0)));

    // Auto-Drop would undo a move in Z; the plate gives no Z target.
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0, 1}}, {"type", "z_max"}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.align"}, {"objects", {0}}, {"type", "z_min"}, {"to_plate", true}}) == OpStatus::Refused);
}

TEST_CASE("A split whose pieces float asks whether to keep their height", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("two_hollow_squares.obj");
    // The two squares lie side by side along X; turned about Y, one stands above the other.
    REQUIRE(apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"rotation", {0., 90., 0.}}}) == OpStatus::Changed);
    std::string error;
    const auto  op = Web::parse_op(json{{"op", "object.split"}, {"object", 0}}, error);
    REQUIRE(server.projects.apply(id, *op, error) == OpStatus::Ask);
    CHECK(error == "Disable Auto-Drop to preserve Z positioning?");
    CHECK(scene(server, id)["objects"].size() == 1);

    CHECK(apply(server, id, {{"op", "object.split"}, {"object", 0}, {"keep_z", true}}) == OpStatus::Changed);
    const json after = scene(server, id);
    REQUIRE(after["objects"].size() == 2);
    CHECK(after["objects"][0]["auto_drop"] == false);
    CHECK(std::max(bbox(after, 0)["min"][2].get<double>(), bbox(after, 1)["min"][2].get<double>()) > 1.);
}

TEST_CASE("Auto orient turns an upside-down model onto its broad face", "[ProjectOps]")
{
    Server            server;
    const std::string id     = server.import("A_upsidedown.obj");
    const json        before = scene(server, id);
    CHECK(apply(server, id, {{"op", "object.orient"}, {"objects", {0}}}) == OpStatus::Changed);
    const json after = scene(server, id);
    CHECK(after["objects"][0]["instances"][0]["transform"] != before["objects"][0]["instances"][0]["transform"]);
    CHECK(bbox(after, 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));
    CHECK(apply(server, id, {{"op", "plate.orient"}, {"plate", 1}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "plate.orient"}, {"plate", 0}}) == OpStatus::Changed);
}

TEST_CASE("Rename and Auto Drop change the object; a bad name is refused", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    CHECK(apply(server, id, {{"op", "object.rename"}, {"object", 0}, {"name", "Box"}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["name"] == "Box");
    CHECK(apply(server, id, {{"op", "object.rename"}, {"object", 0}, {"name", "a/b"}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.rename"}, {"object", 0}, {"name", ""}}) == OpStatus::Refused);

    CHECK(apply(server, id, {{"op", "object.auto_drop"}, {"objects", {0}}, {"auto_drop", false}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["auto_drop"] == false);
    // Lifted, it stays up; Auto Drop back on drops it.
    const json box = bbox(scene(server, id), 0);
    apply(server, id, {{"op", "instance.transform"}, {"object", 0}, {"position", {centre(box, 0), centre(box, 1), 30.}}});
    CHECK(apply(server, id, {{"op", "object.auto_drop"}, {"objects", {0}}, {"auto_drop", true}}) == OpStatus::Changed);
    CHECK(bbox(scene(server, id), 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));
}

TEST_CASE("Deleting a plate moves the plates after it up and its objects off the plates", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    CHECK(apply(server, id, {{"op", "plate.add"}}) == OpStatus::Changed);
    REQUIRE(scene(server, id)["plates"].size() == 2);
    REQUIRE(apply(server, id, {{"op", "object.move_to_plate"}, {"objects", {1}}, {"to", 2}}) == OpStatus::Changed);
    REQUIRE(scene(server, id)["objects"][1]["instances"][0]["plate"] == 2);

    CHECK(apply(server, id, {{"op", "plate.delete"}, {"plate", 3}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "plate.delete"}, {"plate", 1}}) == OpStatus::Changed);
    json after = scene(server, id);
    REQUIRE(after["plates"].size() == 2);
    CHECK(after["objects"][0]["instances"][0]["plate"] == 0);
    CHECK(after["objects"][1]["instances"][0]["plate"] == 1);
    CHECK(after["objects"][1]["instances"][0]["inside"] == true);

    CHECK(apply(server, id, {{"op", "plate.delete"}, {"plate", 0}}) == OpStatus::Changed);
    after = scene(server, id);
    REQUIRE(after["plates"].size() == 1);
    // The cube, on the deleted plate, is now off the plates; the pyramid is on plate 1.
    CHECK(after["objects"][0]["instances"][0]["plate"] == -1);
    CHECK(after["objects"][1]["instances"][0]["plate"] == 0);
    CHECK(apply(server, id, {{"op", "plate.delete"}, {"plate", 0}}) == OpStatus::Refused);
}

TEST_CASE("Plates are renamed, follow a deleted plate's, and undo; the slices stay current", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(apply(server, id, {{"op", "plate.add"}}) == OpStatus::Changed);
    CHECK(scene(server, id)["plates"][1]["name"] == "");
    CHECK(apply(server, id, {{"op", "plate.rename"}, {"plate", 2}, {"name", "x"}}) == OpStatus::Refused);

    const auto model_revision = server.projects.model_revision(id);
    CHECK(apply(server, id, {{"op", "plate.rename"}, {"plate", 1}, {"name", "Second"}}) == OpStatus::Changed);
    CHECK(apply(server, id, {{"op", "plate.rename"}, {"plate", 1}, {"name", "Second"}}) == OpStatus::Unchanged);
    CHECK(server.projects.model_revision(id) == model_revision);
    json now = scene(server, id);
    CHECK(now["plates"][1]["name"] == "Second");
    CHECK(now["undo"] == "Rename Plate");

    CHECK(apply(server, id, {{"op", "plate.delete"}, {"plate", 0}}) == OpStatus::Changed);
    CHECK(scene(server, id)["plates"][0]["name"] == "Second");
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["plates"][1]["name"] == "");
}

TEST_CASE("A locked plate keeps its objects through Arrange and Orient; its lock follows the plate", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    REQUIRE(apply(server, id, {{"op", "object.move_to_plate"}, {"objects", {1}}, {"to", 1}}) == OpStatus::Changed);
    CHECK(scene(server, id)["plates"][0]["locked"] == false);

    CHECK(apply(server, id, {{"op", "plate.lock"}, {"plate", 2}, {"locked", true}}) == OpStatus::Refused);
    const auto model_revision = server.projects.model_revision(id);
    CHECK(apply(server, id, {{"op", "plate.lock"}, {"plate", 0}, {"locked", true}}) == OpStatus::Changed);
    CHECK(apply(server, id, {{"op", "plate.lock"}, {"plate", 0}, {"locked", true}}) == OpStatus::Unchanged);
    CHECK(server.projects.model_revision(id) == model_revision);
    const json locked = scene(server, id);
    CHECK(locked["plates"][0]["locked"] == true);
    CHECK(locked["undo"] == "lock partplate");

    // The desktop's warnings: the locked plate is not arranged or oriented.
    CHECK(apply(server, id, {{"op", "plate.arrange"}, {"plate", 0}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "plate.orient"}, {"plate", 0}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "object.orient"}, {"objects", {0}}}) == OpStatus::Refused);
    // Arranging all moves the pyramid, on plate 2, but not onto plate 1, and leaves the cube.
    CHECK(apply(server, id, {{"op", "plate.arrange"}}) == OpStatus::Changed);
    const json arranged = scene(server, id);
    CHECK(bbox(arranged, 0) == bbox(locked, 0));
    CHECK(arranged["objects"][1]["instances"][0]["plate"] == 1);

    // Moved to the front, plate 2 takes its objects and plate 1 its lock and name along.
    REQUIRE(apply(server, id, {{"op", "plate.rename"}, {"plate", 0}, {"name", "Kept"}}) == OpStatus::Changed);
    CHECK(apply(server, id, {{"op", "plate.move_to_front"}, {"plate", 0}}) == OpStatus::Unchanged);
    CHECK(apply(server, id, {{"op", "plate.move_to_front"}, {"plate", 2}}) == OpStatus::Refused);
    CHECK(apply(server, id, {{"op", "plate.move_to_front"}, {"plate", 1}}) == OpStatus::Changed);
    const json moved = scene(server, id);
    CHECK(moved["undo"] == "move plate to the front");
    CHECK(moved["objects"][0]["instances"][0]["plate"] == 1);
    CHECK(moved["objects"][1]["instances"][0]["plate"] == 0);
    CHECK(moved["objects"][0]["instances"][0]["inside"] == true);
    CHECK(moved["plates"][0]["locked"] == false);
    CHECK(moved["plates"][1]["locked"] == true);
    CHECK(moved["plates"][1]["name"] == "Kept");

    // Undo puts the plates back, lock and all.
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["plates"][0]["locked"] == true);
    CHECK(scene(server, id)["objects"][0]["instances"][0]["plate"] == 0);
}

namespace {

// A column-major 4×4 matrix of the instance's current transformation.
json instance_matrix(const json& scene, size_t object, size_t instance = 0) { return scene["objects"][object]["instances"][instance]["transform"]; }

} // namespace

TEST_CASE("A gizmo's drag sets each instance's matrix and settles it as the gizmo does", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    json              m  = instance_matrix(scene(server, id), 0);
    // Moved up by 30 mm: a move settles a floating instance onto the bed.
    json up = m;
    up[14]  = up[14].get<double>() + 30.;
    CHECK(apply(server, id, {{"op", "instances.transform"}, {"kind", "move"}, {"instances", {{{"object", 0}, {"matrix", up}}}}}) ==
          OpStatus::Changed);
    CHECK(bbox(scene(server, id), 0)["min"][2].get<double>() == Approx(0.).margin(1e-6));

    // Scaled to twice its size about its middle.
    json twice = m;
    for (int i : {0, 5, 10})
        twice[i] = 2. * m[i].get<double>();
    CHECK(apply(server, id, {{"op", "instances.transform"}, {"kind", "scale"}, {"instances", {{{"object", 0}, {"matrix", twice}}}}}) ==
          OpStatus::Changed);
    const json box = bbox(scene(server, id), 0);
    CHECK(size(box, 0) == Approx(40.));
    CHECK(box["min"][2].get<double>() == Approx(0.).margin(1e-6));

    // A flat matrix, a bad kind, or a mirror by a rotation are refused.
    json flat = m;
    flat[10]  = 0.;
    CHECK(apply(server, id, {{"op", "instances.transform"}, {"kind", "move"}, {"instances", {{{"object", 0}, {"matrix", flat}}}}}) ==
          OpStatus::Refused);
    json mirrored = m;
    mirrored[0]   = -m[0].get<double>();
    CHECK(apply(server, id, {{"op", "instances.transform"}, {"kind", "rotate"}, {"instances", {{{"object", 0}, {"matrix", mirrored}}}}}) ==
          OpStatus::Refused);
    std::string error;
    CHECK_FALSE(Web::parse_op(json{{"op", "instances.transform"}, {"kind", "spin"}, {"instances", {{{"object", 0}, {"matrix", m}}}}}, error));
    CHECK_FALSE(Web::parse_op(json{{"op", "instances.transform"}, {"kind", "move"}, {"instances", {{{"object", 0}, {"matrix", {1, 2}}}}}}, error));
}

TEST_CASE("Undo returns to the state before each change, and Redo makes it again", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    const json        imported = scene(server, id);
    CHECK(imported["undo"] == "Load File");
    CHECK(imported["redo"].is_null());

    apply(server, id, {{"op", "object.rename"}, {"object", 0}, {"name", "Box"}});
    apply(server, id, {{"op", "plate.add"}});
    // A refused op makes no step.
    apply(server, id, {{"op", "object.rename"}, {"object", 0}, {"name", ""}});
    CHECK(scene(server, id)["undo"] == "add partplate");

    std::string error;
    CHECK(server.projects.undo(id, false, error) == OpStatus::Changed);
    json now = scene(server, id);
    CHECK(now["plates"].size() == 1);
    CHECK(now["objects"][0]["name"] == "Box");
    CHECK(now["undo"] == "Rename");
    CHECK(now["redo"] == "add partplate");

    CHECK(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["name"] == imported["objects"][0]["name"]);
    CHECK(server.projects.undo(id, true, error) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["name"] == "Box");

    // A new change drops what was undone.
    apply(server, id, {{"op", "object.rename"}, {"object", 0}, {"name", "Cube"}});
    CHECK(scene(server, id)["redo"].is_null());
    CHECK(server.projects.undo(id, true, error) == OpStatus::Unchanged);

    // Undo back past the import: the project is empty, and its mesh blob is released only then.
    while (server.projects.undo(id, false, error) == OpStatus::Changed) {}
    now = scene(server, id);
    CHECK(now["objects"].empty());
    CHECK(now["undo"].is_null());
    CHECK(server.projects.undo(id, true, error) == OpStatus::Changed);
    now = scene(server, id);
    REQUIRE(now["objects"].size() == 1);
    CHECK_FALSE(now["objects"][0]["volumes"][0]["mesh"].get<std::string>().empty());
}

namespace {

// A 20 mm cube with a second part beside it and a modifier, on a model of its own.
Model two_parts()
{
    Model model = Model::read_from_file(std::string(ORCA_TEST_DATA_DIR) + "/20mm_cube.obj");
    ModelObject& object = *model.objects.front();
    object.add_volume(*object.volumes.front())->translate(Vec3d(25, 0, 0));
    object.volumes[1]->name = "second";
    object.add_volume(*object.volumes.front(), ModelVolumeType::PARAMETER_MODIFIER)->name = "modifier";
    object.invalidate_bounding_box();
    return model;
}

// A printer that prints with two filaments.
DynamicPrintConfig two_filaments()
{
    DynamicPrintConfig config = DynamicPrintConfig::full_print_config();
    config.set_key_value("filament_colour", new ConfigOptionStrings{"#FF0000", "#00FF00"});
    return config;
}

Web::OpResult apply_to(Model& model, const json& body, std::string& error)
{
    error.clear();
    const auto op = Web::parse_op(body, error);
    INFO(body.dump() << ": " << error);
    REQUIRE(op);
    int plates = 1;
    return Web::apply_op(*op, model, plates, two_filaments(), error);
}

} // namespace

TEST_CASE("Change Filament sets an object's filament, which its parts then follow", "[ProjectOps]")
{
    Model             model = two_parts();
    ModelObject&      object = *model.objects.front();
    std::string       error;
    // A part's own filament; then the object's clears it.
    CHECK(apply_to(model, {{"op", "volume.set_filament"}, {"object", 0}, {"volumes", {1}}, {"filament", 2}}, error) == Web::OpResult::Changed);
    CHECK(object.volumes[1]->extruder_id() == 2);
    CHECK(apply_to(model, {{"op", "volume.set_filament"}, {"object", 0}, {"volumes", {1}}, {"filament", 2}}, error) == Web::OpResult::Unchanged);
    CHECK(apply_to(model, {{"op", "object.set_filament"}, {"objects", {0}}, {"filament", 2}}, error) == Web::OpResult::Changed);
    CHECK(object.config.extruder() == 2);
    CHECK_FALSE(object.volumes[1]->config.has("extruder"));
    CHECK(Web::object_filament(object) == 2);
    // "Default" of a part is the object's filament; of a modifier, none of its own.
    CHECK(apply_to(model, {{"op", "volume.set_filament"}, {"object", 0}, {"volumes", {0, 2}}, {"filament", 0}}, error) == Web::OpResult::Changed);
    CHECK(object.volumes[0]->config.extruder() == 2);
    CHECK(object.volumes[2]->config.extruder() == 0);
    // There are two filaments.
    CHECK(apply_to(model, {{"op", "object.set_filament"}, {"objects", {0}}, {"filament", 3}}, error) == Web::OpResult::Refused);
    CHECK(apply_to(model, {{"op", "volume.set_filament"}, {"object", 0}, {"volumes", {3}}, {"filament", 1}}, error) == Web::OpResult::Refused);
}

TEST_CASE("Parts are renamed and deleted, but not the last solid one", "[ProjectOps]")
{
    Model        model  = two_parts();
    ModelObject& object = *model.objects.front();
    std::string  error;
    CHECK(apply_to(model, {{"op", "volume.rename"}, {"object", 0}, {"volume", 1}, {"name", "Lid"}}, error) == Web::OpResult::Changed);
    CHECK(object.volumes[1]->name == "Lid");
    CHECK(apply_to(model, {{"op", "volume.rename"}, {"object", 0}, {"volume", 1}, {"name", "a|b"}}, error) == Web::OpResult::Refused);

    // The modifier, then the second part; the first is the last solid one.
    CHECK(apply_to(model, {{"op", "volume.delete"}, {"object", 0}, {"volume", 2}}, error) == Web::OpResult::Changed);
    CHECK(apply_to(model, {{"op", "volume.delete"}, {"object", 0}, {"volume", 1}}, error) == Web::OpResult::Changed);
    REQUIRE(object.volumes.size() == 1);
    CHECK(object.raw_mesh_bounding_box().size().x() == Approx(20));
    CHECK(apply_to(model, {{"op", "volume.delete"}, {"object", 0}, {"volume", 0}}, error) == Web::OpResult::Refused);
    CHECK(error == "Deleting the last solid part is not allowed.");
    CHECK(object.volumes.size() == 1);
}

TEST_CASE("The scene gives each object's and part's filament for the object list", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    const json        object = scene(server, id)["objects"][0];
    CHECK(object["filament"] == 1);
    CHECK(object["volumes"][0]["filament"] == 0);
    std::string error;
    CHECK_FALSE(Web::parse_op(json{{"op", "volume.set_filament"}, {"object", 0}, {"filament", 1}}, error));
    CHECK_FALSE(Web::parse_op(json{{"op", "volume.delete"}, {"object", 0}}, error));
}

TEST_CASE("Add Part puts a primitive at the front left corner of the instance, on the bed", "[ProjectOps]")
{
    Model         model     = two_parts();
    ModelObject&  object    = *model.objects.front();
    ModelInstance& instance = *object.instances.front();
    instance.set_offset(Vec3d(100, 80, 10));
    instance.set_rotation(Vec3d(0, 0, PI / 2));
    object.config.set("extruder", 2);
    object.invalidate_bounding_box();
    const BoundingBoxf3 before = object.instance_bounding_box(0);
    const BoundingBoxf3 parts  = object.instance_bounding_box(0, true);
    std::string error;

    CHECK(apply_to(model, {{"op", "volume.add_primitive"}, {"object", 0}, {"type", "modifier"}, {"shape", "cube"}, {"size", {10, 6, 4}}, {"name", "Generic-Cube"}},
                   error) == Web::OpResult::Changed);
    REQUIRE(object.volumes.size() == 4);
    const ModelVolume& cube = *object.volumes.back();
    CHECK(cube.type() == ModelVolumeType::PARAMETER_MODIFIER);
    CHECK(cube.name == "Generic-Cube");
    CHECK(cube.config.extruder() == 0);
    CHECK(cube.source.is_from_builtin_objects);
    // The instance's rotation moved onto the volumes: the parts stay where they were.
    CHECK(instance.get_matrix_no_offset().isApprox(Transform3d::Identity()));
    const BoundingBoxf3 after = object.instance_bounding_box(0, true);
    CHECK((after.min - parts.min).norm() == Approx(0).margin(1e-6));
    CHECK((after.max - parts.max).norm() == Approx(0).margin(1e-6));
    // Aligned with the bed, beside the instance's right edge, at its front and on its bottom.
    const BoundingBoxf3 box = cube.mesh().transformed_bounding_box(instance.get_matrix() * cube.get_matrix());
    CHECK(box.size().x() == Approx(10));
    CHECK(box.size().y() == Approx(6));
    CHECK(box.min.x() == Approx(before.max.x()));
    CHECK(box.min.y() == Approx(before.min.y()));
    // The object is dropped onto the bed with the new volume.
    CHECK(box.min.z() == Approx(object.instance_bounding_box(0).min.z()));
    CHECK(box.min.z() == Approx(0).margin(1e-6));

    // A part takes the object's filament; without a size, the desktop's default for the bed.
    CHECK(apply_to(model, {{"op", "volume.add_primitive"}, {"object", 0}, {"type", "part"}, {"shape", "torus"}, {"name", "Generic-Torus"}}, error) ==
          Web::OpResult::Changed);
    const ModelVolume& torus = *object.volumes.back();
    CHECK(torus.type() == ModelVolumeType::MODEL_PART);
    CHECK(torus.config.extruder() == 2);
    const Web::PlateLayout layout = Web::plate_layout(two_filaments(), 1);
    const double      side   = 0.1 * std::max(layout.width(), layout.depth());
    // Torus: inner diameter 0.75 side, tube 0.25 side.
    CHECK(torus.mesh().bounding_box().size().x() == Approx(1.25 * side).epsilon(0.01));
    CHECK(torus.mesh().bounding_box().size().z() == Approx(0.25 * side).epsilon(0.01));

    // A size gives each of the shape's dimensions.
    CHECK(apply_to(model, {{"op", "volume.add_primitive"}, {"object", 0}, {"type", "part"}, {"shape", "sphere"}, {"size", {10, 10}}, {"name", "S"}}, error) ==
          Web::OpResult::Refused);
    CHECK(apply_to(model, {{"op", "volume.add_primitive"}, {"object", 0}, {"type", "part"}, {"shape", "cone"}, {"size", {10, 0}}, {"name", "S"}}, error) ==
          Web::OpResult::Refused);
    CHECK(apply_to(model, {{"op", "volume.add_primitive"}, {"object", 0}, {"instance", 1}, {"type", "part"}, {"shape", "disc"}, {"name", "S"}}, error) ==
          Web::OpResult::Refused);
    CHECK_FALSE(Web::parse_op(json{{"op", "volume.add_primitive"}, {"object", 0}, {"type", "text"}, {"shape", "cube"}, {"name", "S"}}, error));
    CHECK_FALSE(Web::parse_op(json{{"op", "volume.add_primitive"}, {"object", 0}, {"type", "part"}, {"shape", "slab"}, {"name", "S"}}, error));
    CHECK(object.volumes.size() == 5);
}

TEST_CASE("Lay on face offers the faces of the object's hull, largest first, off the faces", "[ProjectOps]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    CHECK_FALSE(server.projects.flatten_faces(id, 1));
    const auto faces = server.projects.flatten_faces(id, 0);
    REQUIRE(faces);
    REQUIRE((*faces)["faces"].size() == 6);
    for (const json& face : (*faces)["faces"]) {
        const Vec3d normal(face["normal"][0].get<double>(), face["normal"][1].get<double>(), face["normal"][2].get<double>());
        CHECK(normal.norm() == Approx(1.));
        REQUIRE(face["vertices"].size() > 4);
        // Each outline lies on its face of the cube (±10 mm about its middle), a tenth of a millimetre out.
        const auto& v = face["vertices"][0];
        const Vec3d point(v[0].get<double>(), v[1].get<double>(), v[2].get<double>());
        CHECK(point.dot(normal) == Approx(10.1).margin(0.01));
    }
}

TEST_CASE("Advanced edits validate before publishing, survive undo and feed the slicing model", "[ProjectOps][M8]")
{
    Server server;
    const auto id       = server.import("20mm_cube.obj");
    const auto original = scene(server, id);
    std::string error;
    auto edit = [&](json op) {
        op.update({{"op", "object.edit"}, {"object", 0}, {"volume", 0}});
        return apply(server, id, op);
    };
    REQUIRE(edit({{"action", "adaptive"}, {"quality", 0.5}}) == OpStatus::Changed);
    REQUIRE(scene(server, id)["objects"][0]["profile"].size() > 4);
    CHECK(edit({{"action", "smooth"}, {"radius", 0}}) == OpStatus::Refused);
    REQUIRE(edit({{"action", "smooth"}, {"radius", 3}, {"keep_min", true}}) == OpStatus::Changed);
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["profile"].empty());
    REQUIRE(edit({{"action", "cut"}, {"height", 10}, {"groove", {{"width", 8}, {"depth", 2}, {"angle", 60}}}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"].size() == 2);
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(edit({{"action", "text"}, {"content", "Test"}, {"size", 5}, {"depth", 1}, {"engrave", false},
                {"font", "unknown"}, {"face", 0}, {"point", {0, 0, 0}}}) == OpStatus::Refused);
    for (const char* channel : {"support", "seam", "fuzzy", "material"}) {
        REQUIRE(edit({{"action", "paint"}, {"channel", channel}, {"faces", {{0, 1}, {1, 1}}}}) == OpStatus::Changed);
        CHECK(scene(server, id)["objects"][0]["volumes"][0]["painting"][channel] == json::array({{0, 1}, {1, 1}}));
    }
    const auto painted = scene(server, id);
    CHECK(edit({{"action", "paint"}, {"channel", "support"}, {"faces", {{0, 0}, {120, 1}}}}) == OpStatus::Refused);
    CHECK(edit({{"action", "cut"}, {"height", 25}, {"pins", json::array()}}) == OpStatus::Refused);
    CHECK(edit({{"action", "layers"}, {"profile", {{8, 0.2}, {4, 0.2}}}}) == OpStatus::Refused);
    CHECK(scene(server, id) == painted);
    REQUIRE(edit({{"action", "layers"}, {"profile", {{5, 0.12}, {15, 0.2}}}}) == OpStatus::Changed);
    const auto x = centre(bbox(original, 0), 0), y = centre(bbox(original, 0), 1);
    REQUIRE(edit({{"action", "ears"}, {"points", {{x - 10, y - 10, 3}}}}) == OpStatus::Changed);
    Model model;
    uint64_t revision;
    REQUIRE(server.projects.plate_model(id, 0, model, revision, error));
    CHECK(model.objects[0]->brim_points.size() == 1);
    CHECK(model.objects[0]->layer_height_profile.get().size() == 10);
    REQUIRE(edit({{"action", "cut"}, {"height", 10}, {"pins", {{x - 4, y, 1, 2, true}, {x + 4, y, 1, 2, false}}}}) == OpStatus::Changed);
    auto result = scene(server, id);
    REQUIRE(result["objects"].size() == 3);
    CHECK(size(bbox(result, 0), 2) == Approx(12).margin(.01));
    CHECK(size(bbox(result, 1), 2) == Approx(10).margin(.01));
    CHECK(size(bbox(result, 2), 2) == Approx(4).margin(.01));
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"].size() == 1);
    REQUIRE(edit({{"action", "cut"}, {"axis", 0}, {"height", 8}, {"pins", json::array()}}) == OpStatus::Changed);
    CHECK(size(bbox(scene(server, id), 0), 0) == Approx(8).margin(.01));
}

TEST_CASE("Mesh operations and emboss create new geometry and undo restores the original blob", "[ProjectOps][M8]")
{
    Server server;
    const auto id = server.import("20mm_cube.obj");
    auto original = scene(server, id);
    std::string error;
    auto edit = [&](json op) {
        op.update({{"op", "object.edit"}, {"object", 0}, {"volume", 0}});
        return apply(server, id, op);
    };
    CHECK(edit({{"action", "repair"}}) == OpStatus::Unchanged);
    REQUIRE(edit({{"action", "simplify"}, {"target", 8}}) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["volumes"][0]["mesh"] != original["objects"][0]["volumes"][0]["mesh"]);
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"] == original["objects"]);
    const auto x = centre(bbox(original, 0), 0), y = centre(bbox(original, 0), 1);
    for (const auto& type : {"text", "svg"}) {
        std::string content = std::string(type) == "text" ? "Hi" : "<svg width='20' height='20'><rect width='15' height='15'/></svg>";
        REQUIRE(
            edit({{"action", type}, {"size", 5}, {"depth", 1}, {"engrave", true}, {"face", 0}, {"point", {x, y, 10}}, {"content", content}}) ==
            OpStatus::Changed);
        CHECK(scene(server, id)["objects"][0]["volumes"][1]["type"] == "negative_volume");
        if (std::string(type) == "text") {
            REQUIRE(edit({{"action", "text"}, {"replace", 1}, {"content", "New"}, {"size", 6}, {"font", "Sarabun Medium"},
                          {"depth", 2}, {"engrave", false}}) == OpStatus::Changed);
            const auto volumes = scene(server, id)["objects"][0]["volumes"];
            REQUIRE(volumes.size() == 2);
            CHECK(volumes[1]["lettering"]["content"] == "New");
            CHECK(volumes[1]["lettering"]["font"] == "Sarabun Medium");
            CHECK(volumes[1]["type"] == "part");
            REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
        }
        REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    }
    for (auto action : {"union", "intersect", "subtract"}) {
        Model model;
        auto* obj = model.add_object("cube", "", make_cube(20, 20, 20));
        obj->add_instance();
        auto* tool = obj->add_volume(make_cube(10, 10, 10));
        tool->set_offset(Vec3d(8, 0, 0));
        int plates = 1;
        Web::AdvancedEdit op{json{{"action", action}, {"object", 0}, {"volume", 0}, {"other", 1}}};
        REQUIRE(Web::apply_op(op, model, plates, server.presets.full_config(), error) == Web::OpResult::Changed);
        CHECK(obj->volumes.size() == 1);
    }
}

TEST_CASE("Calibration ramps belong to one tower, including through undo and redo", "[ProjectOps][M8]")
{
    Server server;
    const auto id = server.import("20mm_cube.obj");
    json op       = {{"op", "plate.calibrate"}, {"kind", "pressure"}, {"start", 0}, {"end", 0.01}, {"step", 0}};
    CHECK(apply(server, id, op) == OpStatus::Refused);
    op["step"] = 0.002;
    REQUIRE(apply(server, id, op) == OpStatus::Changed);
    Model model;
    uint64_t revision;
    std::string error;
    Calib_Params p;
    auto read = [&](int plate) { return server.projects.plate_model(id, plate, model, revision, error, nullptr, nullptr, &p); };
    REQUIRE(read(1));
    CHECK(p.mode == CalibMode::Calib_PA_Tower);
    CHECK(p.step == Approx(0.002));
    REQUIRE(read(0));
    CHECK(p.mode == CalibMode::Calib_None);
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK_FALSE(read(1));
    REQUIRE(server.projects.undo(id, true, error) == OpStatus::Changed);
    REQUIRE(read(1));
    CHECK(p.mode == CalibMode::Calib_PA_Tower);
    REQUIRE(apply(server, id, {{"op", "plate.calibrate"}, {"kind", "flow"}}) == OpStatus::Changed);
    REQUIRE(read(2));
    CHECK(p.mode == CalibMode::Calib_None);
    CHECK(model.objects.size() == 9);
}

TEST_CASE("A small spherical paint stroke subdivides a face, survives undo and erases cleanly", "[ProjectOps][M8]")
{
    Server server;
    const auto id = server.import("20mm_cube.obj");
    Model model;
    uint64_t revision;
    std::string error;
    REQUIRE(server.projects.plate_model(id, 0, model, revision, error));
    auto* obj        = model.objects.front();
    const auto* part = obj->volumes.front();
    const auto& its  = part->mesh().its;
    Vec3d center     = Vec3d::Zero();
    for (int k = 0; k < 3; ++k)
        center += its.vertices[its.indices[0][k]].cast<double>() / 3;
    center     = obj->instances.front()->get_matrix() * part->get_matrix() * center;
    json paint = {{"op", "object.edit"},
                  {"object", 0},
                  {"volume", 0},
                  {"action", "paint"},
                  {"channel", "support"},
                  {"revision", revision},
                  {"faces", {{0, 1, center.x(), center.y(), center.z(), 1.0}}}};
    REQUIRE(apply(server, id, paint) == OpStatus::Changed);
    auto rows = scene(server, id)["objects"][0]["volumes"][0]["painting"]["support"];
    REQUIRE(rows.size() > 1);
    for (const auto& row : rows) {
        REQUIRE(row.size() == 11);
        REQUIRE(row.at(0) == 0);
        REQUIRE(row.at(1) == 1);
    }
    CHECK(apply(server, id, paint) == OpStatus::Refused);
    paint.erase("revision");
    paint["faces"] = {{0, 0}};
    REQUIRE(apply(server, id, paint) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["volumes"][0]["painting"].empty());
    REQUIRE(server.projects.undo(id, false, error) == OpStatus::Changed);
    CHECK(scene(server, id)["objects"][0]["volumes"][0]["painting"]["support"] == rows);
}
