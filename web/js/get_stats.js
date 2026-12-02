
function get_stats() {

    var loading_icon = document.getElementById("loading_icon");

    stats_form = {
						"caching" : false,
                        "cache_limit": 0,
                        "plex_identity": plex_identity
                   };

    var stats_data = JSON.stringify(stats_form);

    var xhttp = new XMLHttpRequest();
    xhttp.onreadystatechange = function() {
        if (this.readyState == 4) {
			try {
				var result= JSON.parse(this.responseText);
			} catch(error) {
                if(this.responseText.includes('Maximum execution time of')) {
                    loading_icon.classList.remove("show");
                    document.getElementById("search_wrapped_button").disabled = false;
                    document.getElementById("search_wrapped_button").style.opacity = '1';
                    document.getElementById("plex_signout_button").disabled = false;
                    document.getElementById("plex_signout_button").style.opacity = '1';
                    document.getElementById('results_error').innerHTML = 'PHP runtime exceeded and stopped execution. Admin must shorten wrapped period or perform caching.';
                } else {
                    console.log('Error: ' + error);
                    console.log(this.responseText);
                    loading_icon.classList.remove("show");
                    document.getElementById("search_wrapped_button").disabled = false;
                    document.getElementById("search_wrapped_button").style.opacity = '1';
                    document.getElementById("plex_signout_button").disabled = false;
                    document.getElementById("plex_signout_button").style.opacity = '1';
                    document.getElementById('results_error').innerHTML = "API response can't be parsed.";
                }
                return;
			}
            if(result.error) {
                loading_icon.classList.remove("show");
                document.getElementById("search_wrapped_button").disabled = false;
                document.getElementById("search_wrapped_button").style.opacity = '1';
                document.getElementById("plex_signout_button").disabled = false;
                document.getElementById("plex_signout_button").style.opacity = '1';
                document.getElementById('results_error').innerHTML = result.error;

            } else {
                results = result;
                load_page(results);
            }
        }
    };
    xhttp.withCredentials = true;
    xhttp.open("post", api_url + "get/statistics");
    xhttp.setRequestHeader("Content-Type", "application/json;charset=UTF-8");
    xhttp.setRequestHeader("Authorization", cookie);
    xhttp.send(stats_data);

    loading_icon.classList.add("show");
}

// --- Poster lazy-loading helpers ---------------------------------------------
// Posters are downloaded by the backend in the background, so a freshly requested
// poster may 404 on first paint. posterImgTag() emits an <img> wired to
// handlePosterError(), which asks the backend to fetch the poster, retries a few
// times, then applies the element's fallback (hide / hide parent / illustration).

// posterImgTag builds an <img> HTML string for a cached poster.
// opts: { className, style, alt, fallback } where fallback is "hide",
// "hide-parent", or a URL to an illustration to swap in on final failure.
function posterImgTag(serverHash, ratingKey, thumbPath, opts) {
    opts = opts || {};
    var url = api_url + "get/poster/" + serverHash + "/" + ratingKey + ".jpg";
    var attrs = "";
    attrs += " class='" + (opts.className || "") + "'";
    attrs += " alt='" + (opts.alt || "Poster") + "'";
    if (opts.style) { attrs += " style='" + opts.style + "'"; }
    attrs += " data-poster-hash='" + serverHash + "'";
    attrs += " data-poster-key='" + ratingKey + "'";
    attrs += " data-poster-thumb='" + encodeURIComponent(thumbPath || "") + "'";
    attrs += " data-poster-fallback='" + (opts.fallback || "hide") + "'";
    attrs += " data-poster-retry='0'";
    return "<img src='" + url + "'" + attrs + " onerror='handlePosterError(this)' />";
}

// requestPosterDownload asks the backend to fetch a missing poster (best effort).
function requestPosterDownload(serverHash, ratingKey, thumbPath) {
    if (!thumbPath) { return; }
    try {
        var xhttp = new XMLHttpRequest();
        xhttp.open("post", api_url + "download/poster");
        xhttp.setRequestHeader("Content-Type", "application/json;charset=UTF-8");
        if (typeof functions !== "undefined" && functions.plex_auth && typeof cookie !== "undefined") {
            xhttp.setRequestHeader("Authorization", cookie);
        }
        xhttp.send(JSON.stringify({
            server_hash: serverHash,
            rating_key: parseInt(ratingKey, 10),
            thumb_path: thumbPath
        }));
    } catch (e) { /* best effort, ignore */ }
}

var POSTER_MAX_RETRIES = 4;

// handlePosterError retries a failed poster load, then applies its fallback.
function handlePosterError(img) {
    img.onerror = null; // prevent error loops while we manage retries
    var serverHash = img.getAttribute("data-poster-hash");
    var ratingKey = img.getAttribute("data-poster-key");
    var thumbPath = decodeURIComponent(img.getAttribute("data-poster-thumb") || "");
    var fallback = img.getAttribute("data-poster-fallback") || "hide";
    var attempts = parseInt(img.getAttribute("data-poster-retry") || "0", 10);

    if (attempts === 0) {
        // First failure: trigger a background download before retrying.
        requestPosterDownload(serverHash, ratingKey, thumbPath);
    }

    if (attempts < POSTER_MAX_RETRIES) {
        img.setAttribute("data-poster-retry", attempts + 1);
        setTimeout(function() {
            img.onerror = function() { handlePosterError(img); };
            img.src = api_url + "get/poster/" + serverHash + "/" + ratingKey + ".jpg?r=" + (attempts + 1);
        }, 1200 * (attempts + 1));
        return;
    }

    // Out of retries: apply fallback.
    if (fallback === "hide-parent" && img.parentElement) {
        img.parentElement.style.display = "none";
    } else if (fallback === "hide") {
        img.style.display = "none";
    } else {
        // Treat fallback as an illustration URL.
        img.classList.remove("special-poster");
        img.style.width = "15em";
        img.src = fallback;
    }
}
// -----------------------------------------------------------------------------

// Entry point once statistics (and `functions`) are available: hide the landing
// page and hand over to the story player (web/js/story.js).
function load_page(data){

    if(results.error) {
        document.getElementById('results_error').innerHTML = results.message;
        document.getElementById('loading_icon').classList.remove('show');
        return
    }

    document.getElementById('snowflakes').style.display = 'none';
    document.getElementById('snowflakes2').style.display = 'none';
    document.getElementById('login_content').style.display = 'none';
    document.getElementById('footer').style.display = 'none';

    WrappedStory.start();
}

function create_wrapped_link() {

    document.getElementById("share_wrapped_button").disabled = true;
    document.getElementById("share_wrapped_button").style.opacity = '0.5';

    wrapped_form = {
                        "data" : results,
                        "functions" : functions
                    };

    var wrapped_data = JSON.stringify(wrapped_form);

    // Debug lines
    // console.log(wrapped_data);
    // return;
    
    var bearerToken = ""
    if(functions.plex_auth) {
        bearerToken = cookie
    }

    var xhttp = new XMLHttpRequest();
    xhttp.onreadystatechange = function() {
    if (this.readyState == 4 && (this.status == 200 || this.status == 201 || this.status == 400 || this.status == 500)) {
        try {
            var result= JSON.parse(this.responseText);
        } catch(error) {
            alert("API response can't be parsed.");
            console.log('Error: ' + error);
            console.log(this.responseText);
            document.getElementById("share_wrapped_button").disabled = false;
            document.getElementById("share_wrapped_button").style.opacity = '1';
        }

        if(result.error) {
            alert(result.error);
            document.getElementById("share_wrapped_button").disabled = false;
            document.getElementById("share_wrapped_button").style.opacity = '1';

        } else {
            document.getElementById('share_wrapped_results_url').innerHTML = window.location.href.split('?')[0] + '?hash=' + result.data;
            document.getElementById('share_wrapped_results_title_div').style.display = 'block';
            document.getElementById('share_wrapped_results_div').style.display = 'flex';

            document.getElementById("share_wrapped_button").disabled = true;
            document.getElementById("share_wrapped_button").style.opacity = '0.5';
        }
    }
    };
    xhttp.withCredentials = true;
    xhttp.open("post", api_url + "create/share-link");
    xhttp.setRequestHeader("Content-Type", "application/json;charset=UTF-8");
    xhttp.setRequestHeader("Authorization", bearerToken);
    xhttp.send(wrapped_data);
}

//Converting seconds to time in string
var seconds_in_day = 86400;
var seconds_in_hour = 3600;
var seconds_in_minute = 60;

function seconds_to_time(seconds, comma) {

    if(seconds >= seconds_in_day) {
        var time = seconds_to_days(seconds, comma, functions);
    } else if(seconds >= seconds_in_hour) {
        var time = seconds_to_hours(seconds, comma, functions);
    } else if(seconds >= seconds_in_minute) {
        var time = seconds_to_minutes(seconds, comma, functions);
    } else {
        var time = seconds_to_seconds(seconds, functions);
    }

    return time;
}

function copy_link_user() {

    /* Get the text field */
    var copyText = document.getElementById("share_wrapped_results_url").innerHTML

    /* Copy the text inside the text field */
    navigator.clipboard.writeText(copyText)

    WrappedStory.toast("Link copied to clipboard");

}

function delete_new_link_user() {

    if(!confirm('Are you sure you want to delete this link?')) {
        return;
    }

    cookie_form = {};
    var cookie_data = JSON.stringify(cookie_form);

    var xhttp = new XMLHttpRequest();
    xhttp.onreadystatechange = function() {
        if (this.readyState == 4 && this.status == 200) {

            try {
                var result= JSON.parse(this.responseText);
            } catch(error) {
                console.log('Failed to parse Wrapperr response. Response: ' + this.responseText)
            }
            
            if(!result.error) {
                document.getElementById('share_wrapped_results_url').innerHTML = "";
                document.getElementById('share_wrapped_results_title_div').style.display = 'none';
                document.getElementById('share_wrapped_results_div').style.display = 'none';

                document.getElementById("share_wrapped_button").disabled = false;
                document.getElementById("share_wrapped_button").style.opacity = '1';
            } else {
                console.log(result.error);
            }

        }
    };
    xhttp.withCredentials = true;
    xhttp.open("post", api_url + "delete/user-share-link");
    xhttp.setRequestHeader("Content-Type", "application/json;charset=UTF-8");
    xhttp.setRequestHeader("Authorization", cookie);
    xhttp.send(cookie_data);
    return;
}

function ReplaceStandardStrings(string) {

    var currentTime = new Date()

    try {
        string = string.replaceAll('{track_count}', number_with_spaces(results.user.user_music.data.track_plays))
    } catch (e) {
        console.log('{track_count} replace failed')
    }

    try {
        string = string.replaceAll('{movie_count}', number_with_spaces(results.user.user_movies.data.movie_plays))
    } catch (e) {
        console.log('{movie_count} replace failed')
    }

    try {
        string = string.replaceAll('{show_count}', number_with_spaces(results.user.user_shows.data.show_plays))
    } catch (e) {
        console.log('{show_count} replace failed')
    }

    try {
        var username = results.user.name
        if(results.user.friendlyname !== "") {
            username = results.user.friendlyname
        }
        string = string.replaceAll('{user}', username)
    } catch (e) {
        console.log('{user} replace failed')
    }

    try {
        string = string.replaceAll('{username}', results.user.name)
    } catch (e) {
        console.log('{username} replace failed')
    }

    try {
        string = string.replaceAll('{user_id}', results.user.id)
    } catch (e) {
        console.log('{user_id} replace failed')
    }

    try {
        string = string.replaceAll('{wrapperr_version}', wrapperr_version)
    } catch (e) {
        console.log('{wrapperr_version} replace failed')
    }

    try {
        string = string.replaceAll('{application_name}', application_name)
    } catch (e) {
        console.log('{application_name} replace failed')
    }

    try {
        const splits = results.date.split('-');
        string = string.replaceAll('{current_year}', splits[0])
    } catch (e) {
        console.log('{current_year} replace failed')
    }

    try {
        string = string.replaceAll('{current_date}', results.date)
    } catch (e) {
        console.log('{current_date} replace failed')
    }

    return string

  }

