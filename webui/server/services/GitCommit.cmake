# Writes OUT, a header defining ORCA_WEB_COMMIT as the commit the sources are checked out at (short
# hash, "+" when they have changes), or "" outside a git checkout. Run at each build; the header only
# changes, and HealthService.cpp is only compiled again, when the commit does.
execute_process(COMMAND git rev-parse --short=10 HEAD WORKING_DIRECTORY "${SRC}"
                OUTPUT_VARIABLE commit OUTPUT_STRIP_TRAILING_WHITESPACE RESULT_VARIABLE failed ERROR_QUIET)
if(failed)
    set(commit "")
else()
    execute_process(COMMAND git status --porcelain --untracked-files=no WORKING_DIRECTORY "${SRC}"
                    OUTPUT_VARIABLE changes OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
    if(changes)
        string(APPEND commit "+")
    endif()
endif()
file(CONFIGURE OUTPUT "${OUT}" CONTENT "#pragma once\n#define ORCA_WEB_COMMIT \"${commit}\"\n" @ONLY)
