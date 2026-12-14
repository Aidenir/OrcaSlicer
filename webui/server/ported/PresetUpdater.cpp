// Ported from src/slic3r/Utils/PresetUpdater.cpp
//
// is_vendor_wanted() and PresetUpdater::priv::check_installed_vendor_profiles(), without the GUI: the
// app config comes in as an argument instead of from wxGetApp(), and the vendors are installed with
// install_vendor_bundles_from_resources() directly, which is all install_bundles_rsrc() does.

#include "presets/InstalledVendors.hpp"

#include "libslic3r/AppConfig.hpp"
#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/Semver.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/filesystem/path.hpp>
#include <boost/log/trivial.hpp>

#include <set>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

// Orca: whether the bundle for `vendor_name` is meant for this user.
// A vendor only appears in AppConfig::vendors() once one of its printer models
// has been selected, so an unlisted vendor is not in use and its cache must not
// prompt. The two Orca bundles are never selected that way but are always
// needed. `explicitly_allowed` carries vendors the user has just confirmed in
// check_new_vendors(); they are installed before any of their printers is
// selected, so they cannot be enabled yet.
bool is_vendor_wanted(const AppConfig::VendorMap &enabled_vendors,
                      const std::set<std::string> &explicitly_allowed,
                      const std::string &vendor_name)
{
    return vendor_name == PresetBundle::ORCA_DEFAULT_BUNDLE
        || vendor_name == PresetBundle::ORCA_FILAMENT_LIBRARY
        || enabled_vendors.find(vendor_name) != enabled_vendors.end()
        || explicitly_allowed.find(vendor_name) != explicitly_allowed.end();
}

} // namespace

// Orca: copy/update the vendor profiles from resource to system folder
void check_installed_vendor_profiles(const AppConfig &app_config)
{
    BOOST_LOG_TRIVIAL(info) << "[Orca Updater]:Checking whether the profile from resource is newer";

    const boost::filesystem::path rsrc_path = boost::filesystem::path(resources_dir()) / "profiles";

    const auto enabled_vendors = app_config.vendors();

    std::set<std::string> bundles;
    // A vendor is named by its profile or, where the build ships preset caches
    // instead of the raw profile JSONs, by its cache alone.
    for (const std::string &vendor_name : vendor_names_in(rsrc_path)) {
        const auto is_vendor_enabled = is_vendor_wanted(enabled_vendors, {}, vendor_name);
        if (is_vendor_installed(vendor_name)) {
            if (is_vendor_enabled) {
                // Orca: whichever form of the vendor resources ships at the newer
                // version is the one installing lays down, and the one to judge
                // what is installed against.
                Semver resource_ver = resource_vendor_version(vendor_name);
                // Orca: a vendor installed as a preset cache has no profile
                // beside it; the version it was installed at is in the cache.
                Semver vendor_ver = installed_vendor_version(vendor_name);

                if (vendor_ver < resource_ver) {
                    BOOST_LOG_TRIVIAL(info) << "[Orca Updater]:found vendor " << vendor_name << " newer version "
                                            << resource_ver.to_string() << " from resource, old version " << vendor_ver.to_string();
                    bundles.insert(vendor_name);
                }
            } else {
                // need to be removed because not installed
                remove_installed_vendor(vendor_name);
            }
        } else if (is_vendor_enabled) {
            bundles.insert(vendor_name);
        }
    }

    if (bundles.size() > 0) {
        if (!install_vendor_bundles_from_resources(std::vector(bundles.begin(), bundles.end())))
            BOOST_LOG_TRIVIAL(error) << "Failed to install bundles from resources";
    }
}

}} // namespace Slic3r::Web
