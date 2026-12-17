#include "http/HttpServer.hpp"
#include "http_test_client.hpp"
#include "services/ModelLinks.hpp"
#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>
#include <string>

TEST_CASE("Model links resolve provider files and keep sign-in scoped to one site", "[model-links]")
{
    using namespace Slic3r::Web;
    using nlohmann::json;
    HttpServer::Options opts;
    opts.port = 0;
    HttpServer http(opts);
    register_model_links(http, [](const std::string& url, const std::string& token, const json& body, bool binary) -> std::string {
        if (binary) {
            if (!token.empty())
                return "leaked";
            if (url == "https://makerworld.bblmw.com/makerworld/box.3mf?key=a%2Bb%3D&part=1")
                return "profile";
            return url == "https://cdn.thingiverse.com/file" || url == "https://files.printables.com/file" ||
                           url == "https://s3.us-east-1.amazonaws.com/file" ?
                       "mesh" :
                       "wrong";
        }
        if (url == "https://api.bambulab.com/v1/user-service/user/login") {
            if (body.at("account") == "two@example.com")
                return R"({"loginType":"tfa","tfaKey":"key"})";
            if (body.contains("password"))
                return R"({"loginType":"verifyCode"})";
            if (body.at("code") == "012345" && body.at("account") == "owner@example.com")
                return R"({"accessToken":"private"})";
        }
        if (url == "https://bambulab.com/api/sign-in/tfa" && body.at("tfaCode") == "123456" && body.at("tfaKey") == "key")
            return R"({"accessToken":"private"})";
        if (url == "https://api.bambulab.com/v1/design-service/design/42")
            return R"({"title":"Box","modelId":"US1","instances":[{"title":"Lid","id":9,"profileId":33,"extention":{"modelInfo":{"plates":[{"thumbnail":{"url":"https://makerworld.bblmw.com/makerworld/plate.png"}}]}}}]})";
        if (url == "https://api.bambulab.com/v1/design-service/instance/9/f3mf?type=download") {
            if (token == "signed")
                return R"({"url":"https://makerworld.bblmw.com/makerworld/box.3mf?key=a%2Bb%3D&part=1"})";
            if (token == "badhost")
                return R"({"url":"https://makerworld.bblmw.com.example.org/model.3mf"})";
            return "{}";
        }
        if (url == "https://api.bambulab.com/v1/iot-service/api/user/profile/33?model_id=US1" && token == "private")
            return R"({"url":"https://s3.us-east-1.amazonaws.com/file"})";
        if (url == "https://api.printables.com/graphql/") {
            if (body.at("variables").contains("print"))
                return R"({"data":{"getDownloadLink":{"output":{"link":"https://files.printables.com/file"}}}})";
            return R"({"data":{"print":{"name":"Box","stls":[{"id":"9","name":"lid.stl","fileSize":4,"filePreviewPath":"media/prints/42/lid.png"}]}}})";
        }
        if (url == "https://api.thingiverse.com/things/42/files?per_page=100")
            return R"([{"id":9,"name":"lid.stl","thumbnail":"https://cdn.thingiverse.com/lid.png","download_url":"https://cdn.thingiverse.com/file"},{"id":8,"name":"bad.stl","thumbnail":"https://cdn.thingiverse.com@localhost/file","download_url":"https://cdn.thingiverse.com@localhost/file"}])";
        return "{}";
    });
    std::string error;
    REQUIRE(http.start(error));
    auto call = [&](json body) {
        return webui_test::fetch(http.port(), boost::beast::http::verb::post, "/api/v1/model-links", body.dump());
    };
    auto files = [&](const std::string& site) {
        return json::parse(call({{"action", "list"}, {"site", site}, {"id", "42"}}).body).at("files");
    };
    CHECK(files("printables")[0]["preview"] == "https://media.printables.com/media/prints/42/lid.png");
    CHECK(files("makerworld")[0]["preview"] == "https://makerworld.bblmw.com/makerworld/plate.png");
    CHECK(files("thingiverse")[0]["preview"] == "https://cdn.thingiverse.com/lid.png");
    CHECK_FALSE(files("thingiverse")[1].contains("preview"));
    json request{{"action", "download"}, {"id", "42"}, {"file", "9"}};
    for (auto site : {"printables", "thingiverse"}) {
        request["site"] = site;
        CHECK(call(request).body == "mesh");
    }
    request["file"] = "8";
    CHECK(call(request).status == 502);
    request["file"] = "9";
    request["site"] = "makerworld";
    CHECK(call(request).status == 403);
    auto connect = [&](const std::string& token) {
        return json::parse(call({{"action", "connect"}, {"site", "makerworld"}, {"token", token}}).body).at("session");
    };
    request["session"] = connect("signed");
    CHECK(call(request).body == "profile");
    request["session"] = connect("badhost");
    CHECK(call(request).status == 502);
    auto challenge = json::parse(
        call({{"action", "connect"}, {"site", "makerworld"}, {"email", "owner@example.com"}, {"password", "sample"}}).body);
    REQUIRE(challenge.at("state") == "email");
    auto login = call({{"action", "connect"}, {"site", "makerworld"}, {"session", challenge.at("session")}, {"code", "012345"}});
    REQUIRE(login.status == 200);
    CHECK(login.body.find("private") == std::string::npos);
    request["session"] = json::parse(login.body).at("session");
    CHECK(call(request).body == "mesh");
    request["site"] = "thingiverse";
    CHECK(call(request).status == 403);
    request["site"] = "makerworld";
    CHECK(call({{"action", "disconnect"}, {"site", "makerworld"}, {"session", request.at("session")}}).status == 200);
    CHECK(call(request).status == 403);
    CHECK(call({{"action", "list"}, {"site", "printables"}, {"id", "../bad"}}).status == 400);
    auto totp = json::parse(
        call({{"action", "connect"}, {"site", "makerworld"}, {"email", "two@example.com"}, {"password", "sample"}}).body);
    REQUIRE(totp.at("state") == "totp");
    CHECK_FALSE(totp.contains("tfaKey"));
    auto verify = call({{"action", "connect"}, {"site", "makerworld"}, {"session", totp.at("session")}, {"code", "123456"}});
    REQUIRE(verify.status == 200);
    request["session"] = json::parse(verify.body).at("session");
    CHECK(call(request).body == "mesh");
    CHECK(call({{"action", "connect"}, {"site", "thingiverse"}, {"token", "bad\nheader"}}).status == 502);
}
