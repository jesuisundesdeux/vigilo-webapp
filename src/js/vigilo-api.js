import * as vigiloconfig from './vigilo-config';
import localDataManager from './localDataManager';


const CONTENT_TYPE_X_WWW_FORM_URLENCODED = "application/x-www-form-urlencoded"
const CONTENT_TYPE_JPEG = "image/jpeg"

function baseUrl() {
    return decodeURIComponent(vigiloconfig.getInstance().api_path)
};

import {request, randomToken, versionAtLeast, forgetRequests, PHOTO_MISSING} from './utils';
var issue_cache = {};

// Is the backend of the instance at least `version`? false when it can't be told
export async function backendAtLeast(version) {
    try {
        return versionAtLeast((await getScope()).backend_version, version);
    } catch (e) {
        return false;
    }
}

/**
 * Options of a request made with a moderator key: in a header (backend >= 0.0.44), so that it is
 * neither in the logs nor in the history; in the URL for an older instance, which only knows ?key=.
 */
async function withKey(options, key) {
    if (!key) {
        return options;
    }
    if (await backendAtLeast("0.0.44")) {
        options.headers = Object.assign({}, options.headers, { "X-Vigilo-Key": key });
    } else {
        options.url += (options.url.indexOf("?") >= 0 ? "&" : "?") + "key=" + encodeURIComponent(key);
    }
    return options;
}

/*
 * Original photos for a moderator. An <img> can't send a header: acl.php gives a photo pass (pkey,
 * only good for reading photos, 24 h; backend >= 0.0.44). Older instances: the key itself.
 */
const PASS_MARGIN = 600; // seconds before the end from which the pass is renewed
var photoAccess = { param: "", expires: 0 };

function setPhotoAccess(key, answer, inHeader) {
    if (!inHeader) {
        photoAccess = { param: "&key=" + encodeURIComponent(key), expires: 0 };
    } else if (answer.photo_pass) {
        photoAccess = { param: "&pkey=" + encodeURIComponent(answer.photo_pass), expires: parseInt(answer.photo_pass_expires) || 0 };
    } else {
        photoAccess = { param: "", expires: 0 };
    }
}

// Page left open for a long time: new pass, and new addresses of the photos
async function renewPhotoAccess() {
    if (photoAccess.expires === 0 || photoAccess.expires - PASS_MARGIN > Date.now() / 1000) {
        return;
    }
    photoAccess = { param: "", expires: 0 };
    await openPhotoAccess(localDataManager.activeModeratorKey()).catch(() => {});
    clearIssueCache();
}

/** Role of the key ({role}); a moderator's key also opens the original photos */
export async function openPhotoAccess(key) {
    if (!key) {
        return {};
    }
    var inHeader = await backendAtLeast("0.0.44");
    var answer = await acl(key);
    if ((answer.role == "admin" || answer.role == "moderator") && !localDataManager.isModerationOff()) {
        setPhotoAccess(key, answer, inHeader);
    }
    return answer;
}

/**
 * Empty the observation cache, so the next getIssues() re-fetches from the backend.
 * Called after creating/editing an observation to refresh the list and map in place
 * (a just-created one shows up where the instance serves non-approved observations).
 */
export function clearIssueCache() {
    issue_cache = {};
    forgetRequests("get_issues.php");
}

// Rank of a resolution status: 1 resolved > 4 reported resolved > 3 in progress > 2 taken into account > 0
const STATUS_RANK = {1: 4, 4: 3, 3: 2, 2: 1, 0: 0};

/**
 * One item per observation: before backend 0.0.27, an observation linked to several resolutions
 * came once per resolution (possibly with a pending status first). Keep its most advanced status.
 */
function uniqueIssues(items) {
    var best = new Map();
    items.forEach((item) => {
        var seen = best.get(item.token);
        if (seen === undefined || (STATUS_RANK[item.status] || 0) > (STATUS_RANK[seen.status] || 0)) {
            best.set(item.token, item);
        }
    });
    return items.filter((item) => best.get(item.token) === item);
}
export async function getIssues(options) {
    /**
     * - int GET['c'] : (Facultatif) : filtre selon catégorie
     * - int GET['t'] : (Facultatif) : filtre les observations du jour
     * - str GET['scope'] : (Facultatif) : filtre identifiant de la ville
     * - int GET['status'] : (Facultatif) : status de l'observation
     * - int GET['token'] : (Facultatif) : token de l'observation
     * - int GET['count'] : (Facultatif) : nombre d'observations à retourner
     * - int GET[''offset'] : (Facultatif) : Offset de la liste de resultat (GET['count'] obligatoire)
     */
    options = options || {};
    await renewPhotoAccess();
    options.scope = vigiloconfig.getInstance().scope
    var url = baseUrl() + "/get_issues.php?" + Object.entries(options).map((kv) => {
        return kv[0] + "=" + encodeURIComponent(kv[1])
    }).join("&")

    if (issue_cache[url] !== undefined){
        return Promise.resolve(issue_cache[url]);
    }

    return new Promise((resolve, reject) => {
        vigiloconfig.getCategories()
            .then((cats) => {
                request(url)
                    .then((obj) => {
                        var data = obj.map((item) => {
                            item.lon_float = parseFloat(item.coordinates_lon);
                            item.lat_float = parseFloat(item.coordinates_lat);
                            item.status = parseInt(item.status);
                            item.approved = parseInt(item.approved);
                            var cat = cats[item.categorie] || {};
                            item.color = cat.color || "#9e9e9e";
                            item.resolvable = cat.resolvable || false;
                            item.date_obj = new Date(parseInt(item.time) * 1000);
                            // User types (#382) and estimated end date (#383), backend >= 0.0.42
                            // (absent on older instances: empty / none)
                            item.usertypes = Array.isArray(item.usertypes) ? item.usertypes.map((u) => parseInt(u)) : [];
                            item.usersubtypes = Array.isArray(item.usersubtypes) ? item.usersubtypes.map((u) => parseInt(u)) : [];
                            item.end_estimated = parseInt(item.end_estimated) || 0;
                            item.end_estimated_obj = item.end_estimated > 0 ? new Date(item.end_estimated * 1000) : null;
                            // Panels (photo + comment + address + map) generated by the backend:
                            // pixelated until the observation is approved
                            item.img_thumb_panel = baseUrl() + "/generate_panel.php?s=150&token=" + item.token;
                            item.img_panel = baseUrl() + "/generate_panel.php?s=800&token=" + item.token;
                            var secretid = localDataManager.getTokenSecretId(item.token);
                            // no photo on the server (backend >= 0.0.45): default image, nothing to ask for
                            // (field absent on older instances: the photo is requested, see main.js)
                            item.no_photo = item.photo !== undefined && parseInt(item.photo) === 0;
                            if (item.no_photo) {
                              item.img = item.img_thumb = item.img_panel = item.img_thumb_panel = PHOTO_MISSING;
                            } else if (photoAccess.param) {
                              // moderators see every original photo (refused, e.g. pass expired: the image falls
                              // back on the pixelated panel)
                              item.img = item.img_thumb = baseUrl() + "/get_photo.php?token=" + item.token + photoAccess.param;
                            } else if (item.approved == 1) {
                              // original photo, only served by the backend once the observation is approved
                              item.img = item.img_thumb = baseUrl() + "/get_photo.php?token=" + item.token;
                            } else if (secretid) {
                              // the author's own observation: generate_panel.php serves it unpixelated with its secretid
                              item.img = item.img_panel + "&secretid=" + encodeURIComponent(secretid);
                              item.img_thumb = item.img_thumb_panel + "&secretid=" + encodeURIComponent(secretid);
                            } else {
                              // not approved yet: keep the pixelated panel (privacy: faces, plates...)
                              item.img = item.img_panel;
                              item.img_thumb = item.img_thumb_panel;
                            }
                            item.permLink = window.location.origin + window.location.pathname + "?token=" + item.token + "&instance=" + encodeURIComponent(vigiloconfig.getInstance().name);
                            return item
                        })
                        data = uniqueIssues(data);
                        issue_cache[url] = data;
                        resolve(data)
                    })
                    .catch(reject)
            })
            .catch(reject);
    });
};

function generateToken() {
    return randomToken("AZERTYUIOPQSDFGHJKLMWXCVBN1234567890", 8);
}

export async function createIssue(data, key) {
    if (data.token === undefined || data.token == ""){
      data.token = generateToken();
    }
    var options = {
        url: baseUrl() + "/create_issue.php",
        method: "POST",
        headers: {
            "Content-Type": CONTENT_TYPE_X_WWW_FORM_URLENCODED
        },
        body: data

    }
    return request(await withKey(options, key))
}

export function createResolution(data) {
    if (data.token === undefined || data.token == ""){
      data.token = generateToken();
    }
    var opts = "";

    var options = {
        url: baseUrl() + "/create_resolution.php"+opts,
        method: "POST",
        headers: {
            "Content-Type": CONTENT_TYPE_X_WWW_FORM_URLENCODED
        },
        body: data

    }
    return request(options)
}

// key: moderator key (an approved observation's photo can only be replaced with it)
// Photo as base64 in a form (backend >= 0.0.16; older backends are no longer supported)
export async function addImage(token, secretId, data, isResolution, key) {
    var options = {
        url: baseUrl() + "/add_image.php?token=" + token + "&secretid=" + secretId + "&method=base64"+(isResolution?"&type=resolution":""),
        method: "POST",
        headers: {
            "Content-Type": CONTENT_TYPE_X_WWW_FORM_URLENCODED
        },
        body: {
            imagebin64: data
        }

    }
    return request(await withKey(options, key))
}


// never cached: the answer depends on the key, sent in a header
export async function acl(key){
  return request(await withKey({ url: baseUrl() + "/acl.php" }, key), true)
}

export async function approve(key, token, status){
  var options = await withKey({
    url: baseUrl() + "/approve.php?token=" + token + "&approved=" + status,
    }, key);
    // never cached: the same action can be repeated on an observation (approve, unapprove, approve...)
    return request(options, true)
}

export function deleteIssue(token, secretId) {
    var options = {
      url: baseUrl() + "/delete.php?secretid=" + secretId + "&token=" + token,
      }
      return request(options)
  }
  

export function getScope(){
    var url = baseUrl() + "/get_scope.php?scope=" + vigiloconfig.getInstance().scope;
    return request(url);
}

/** Panel (pixelated photo) of an observation, `size` pixels wide */
export function panelUrl(token, size) {
    return baseUrl() + "/generate_panel.php?s=" + size + "&token=" + token;
}

/** Photo of a validated resolution */
export function resolutionPhotoUrl(token) {
    return baseUrl() + "/get_photo.php?type=resolution&token=" + token;
}

/** Resolutions of a published observation (backend >= 0.0.44), [] when none or with an older backend */
export async function getResolutions(token) {
    if (!await backendAtLeast("0.0.44")) {
        return [];
    }
    return request(baseUrl() + "/get_resolutions.php?token=" + encodeURIComponent(token), true)
        .then((r) => (r && Array.isArray(r.resolutions)) ? r.resolutions : [])
        .catch(() => []);
}

// Banner (announcement) configured in the admin, or null (no banner, or older backend without the route).
// The instance scope is passed so a banner can target only some scopes (backend >= 0.0.38).
// Returns the list of active banners (most recent first), [] on error or when there is none.
// The banner feature requires the backend's banners list (>= 0.0.39); an older instance gives [].
export function getBanner(){
    var scope = (vigiloconfig.getInstance() || {}).scope;
    return request(baseUrl() + "/get_banner.php" + (scope ? "?scope=" + encodeURIComponent(scope) : ""))
        .then((r) => (r && Array.isArray(r.banners)) ? r.banners : [])
        .catch(() => []);
}
