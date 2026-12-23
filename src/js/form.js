import $ from 'jquery';
import L from 'leaflet';
import { geocoder, geocoders } from 'leaflet-control-geocoder';
import 'leaflet.fullscreen'; // registers the fullscreenControl map option
import { locate } from 'leaflet.locatecontrol';
import { addBaseLayers } from './map-layers';
import piexif from 'piexifjs';

import * as vigilo from './vigilo-api';
import * as vigiloconfig from './vigilo-config';
import * as list from './issue-list';
import * as map from './issue-map';
import { initRelatedIssues, setRelatedReference, resetRelatedIssues, selectedRelatedTokens } from './related-issues';
import { distance } from './utils';
import errorCard from '../html/error';
import ImageDrawable from './image-drawable';
import { openPanoramaxCapture } from './panoramax-capture';
import { deleteDraft } from './photo-drafts';
import LocalDataManager from './localDataManager';
import dataManager from './dataManager';

import i18next from 'i18next';

// Observation the resolution being written was started from (resolution mode), or null
var resolutionIssue = null;
// Photo draft the observation is made from (see photo-drafts.js), deleted once sent
var currentDraftId = null;
// Edited observation: its photo is sent again only when replaced, drawn on or rotated
var photoChanged = false;
// User types (#382): active types proposed for the chosen category (empty on backends < 0.0.42)
var activeUsertypes = [];
// All active types of the instance, before the category restriction (#382, 0.0.43)
var allActiveUsertypes = [];
// Categories map (id -> {usertypes, enddate, ...}) for the per-category restriction and end-date default
var categoriesMap = {};
// Backend >= 0.0.42 (get_usertypes.php answered): user-type and end-date fields available
var usertypesSupported = false;
// When a single type is active it is assigned automatically (field hidden unless it has subtypes); null otherwise
var singleUsertypeId = null;
// Category whose types/end-date default are currently applied. Guards against the synthetic "change"
// Materialize FormSelect.init fires asynchronously, which would otherwise rebuild the field and wipe an
// edit's pre-checked types. null = none applied yet.
var appliedCat = null;

/** Show the fields of an observation or of a resolution */
function setFormMode(resolution) {
  $("#modal-form .onissueonly").toggle(!resolution);
  $("#modal-form .onresolutiononly").toggle(resolution);
  // hidden fields must not block the browser's validation
  $("#issue-cat, #issue-address").prop("required", !resolution);
}

window.startForm = async function (token) {
  clearForm()
  setFormMode(false);
  var modal = M.Modal.getInstance($("#modal-form")[0]);
  modal.open();
  await initFormMap();

  // "Clear all" only for a new observation
  $("#form-clear").toggle(token === undefined);

  if (token !== undefined) {
    // every observation, even one hidden by the filters (e.g. just posted and not approved yet,
    // or opened from a link): fall back to fetching this single one from the backend, as viewIssue does
    var issues = await vigilo.getIssues();
    var issue = issues.filter(item => item.token == token)[0];
    if (issue === undefined) {
      issue = (await vigilo.getIssues({ token: token }).catch(() => [])).filter(item => item.token == token)[0];
    }
    if (issue === undefined) {
      // observation not found (deleted, or backend unavailable): nothing to edit
      return;
    }

    $("#issue-token").val(token);

    $("input[type='file']").prop("required", false)
    // current photo: sent again only if replaced, drawn on or rotated
    if (!issue.no_photo) {
      renderImage(issue.img, true)
    }

    setFormMapPoint([issue.lat_float, issue.lon_float], issue.address);
    setDate(issue.date_obj)
    setTime(issue.date_obj.getHours(), issue.date_obj.getMinutes());

    // Keep the observation's own category selectable even if it is now disabled (not proposed otherwise)
    if ($("#issue-cat option[value='" + parseInt(issue.categorie) + "']").length === 0) {
      $("<option>").attr("value", issue.categorie).text(i18next.t("category-name-" + issue.categorie)).appendTo("#issue-cat");
    }
    $("#issue-cat option").filter(function () {
      return $(this).val() == issue.categorie;
    }).prop('selected', true);
    $("#issue-cat").parent().find("input[type='text']").val(i18next.t("category-name-"+issue.categorie));

    $("#issue-comment").val(issue.comment);
    $("#issue-explanation").val(issue.explanation);

    // User types (#382), subtypes (0.0.43) and estimated end date (#383)
    if (usertypesSupported) {
      // Rebuild the type field for this observation's category, then tick its types and subtypes.
      // appliedCat is set so the synthetic "change" from FormSelect.init does not rebuild and clear them.
      appliedCat = parseInt(issue.categorie, 10);
      applyCategoryUsertypes();
      var ids = (issue.usertypes || []).map((u) => String(u));
      $("#issue-usertypes input[name='issue-usertype']").each(function () {
        this.checked = ids.indexOf($(this).val()) >= 0;
        if (this.checked) {
          $("#issue-usertypes .usertype-subtypes[data-parent='" + $(this).val() + "']").removeClass("hide");
        }
      });
      var subids = (issue.usersubtypes || []).map((u) => String(u));
      $("#issue-usertypes input[name='issue-usersubtype']").each(function () {
        this.checked = subids.indexOf($(this).val()) >= 0;
      });
      // Existing end date shown as an explicit "Date définie" (a stored date can't be mapped to a bucket)
      if (issue.end_estimated_obj) {
        setEndDuration("custom");
        setEndDate(issue.end_estimated_obj);
      } else {
        setEndDuration("none");
        setEndDate(null);
      }
    }
    M.updateTextFields()
  }
}

/**
 * New observation from a photo draft (see photo-drafts.js): photo, position and date of
 * the shot. draft.image is a data URL.
 */
window.startFormFromDraft = async function (draft) {
  await window.startForm();
  currentDraftId = draft.id;
  $("#issue-picture").prop("required", false);
  renderImage(draft.image);
  var date = new Date(draft.date);
  setDate(date);
  setTime(date.getHours(), date.getMinutes());
  if (draft.lat !== null && draft.lon !== null) {
    setFormMapPoint([draft.lat, draft.lon]);
  }
  M.updateTextFields();
}

/**
 * Resolution of an observation (button of the observation window): picture, date, comment
 * and the observations it resolves (similar ones offered, see related-issues.js)
 */
window.startResolution = async function (token) {
  var issues = await vigilo.getIssues();
  var issue = issues.find((i) => i.token == token);
  if (issue === undefined) {
    return;
  }
  clearForm();
  resolutionIssue = issue;
  setFormMode(true);
  $("#form-clear").hide();
  var now = new Date();
  setDate(now);
  setTime(now.getHours(), now.getMinutes());
  M.updateTextFields();
  var issueModal = M.Modal.getInstance($("#modal-issue")[0]);
  if (issueModal && issueModal.isOpen) {
    issueModal.close();
  }
  M.Modal.getInstance($("#modal-form")[0]).open();
  await setRelatedReference(issue);
}

function clearForm() {
  resolutionIssue = null;
  currentDraftId = null;
  photoChanged = false;
  $('#modal-form form').trigger("reset");
  // hidden inputs are not reset by the form
  $("#issue-token").val("");
  // A picture is required, from the gallery or from the camera button (see file change handler)
  $("#issue-picture").prop("required", true);
  setPictureSource("");
  $("#picture-preview").off(".drawable .drawable-edit .form").removeClass("drawable fullscreen").empty();
  $("#picture-preview").next().addClass('hide');
  photoLocatePending = false;
  if (mapmarker !== undefined) {
    mapmarker.remove()
  }
  $("#modal-form-loader .determinate").css("width", "10%");

  // User types, subtypes and estimated end date (#382 / #383)
  appliedCat = null;
  $("#issue-usertypes input").prop("checked", false);
  $("#issue-usertypes .usertype-subtypes").addClass("hide");
  $("#issue-usertypes-field").removeClass("invalid");
  setEndDate(null);
  setEndDuration("none");

  $("#related-issues").removeClass("invalid");
  resetRelatedIssues();
  if (!WE_ARE_ON_A_MOBILE && M.FormSelect.getInstance($("#issue-cat")[0])) {
    M.FormSelect.init($("#issue-cat"));
  }

  if (!WE_ARE_ON_A_MOBILE) {
    M.Datepicker.init($("#issue-date"), {
      container: 'body',
      firstDay: (i18next.getResourceBundle(i18next.language).datepicker ? i18next.getResourceBundle(i18next.language).datepicker.firstDay : 0),
      format: (i18next.getResourceBundle(i18next.language).datepicker ? i18next.getResourceBundle(i18next.language).datepicker.format : "mmm dd, yyyy"),
      i18n: (i18next.getResourceBundle(i18next.language).datepicker ? i18next.getResourceBundle(i18next.language).datepicker : {}),
      autoClose: true,
      onSelect: (date) => {
        M.Timepicker.getInstance($("#issue-time")).open()
      }
    });
    // Estimated end date (#383): plain date picker, no time coupling
    M.Datepicker.init($("#issue-enddate"), {
      container: 'body',
      firstDay: (i18next.getResourceBundle(i18next.language).datepicker ? i18next.getResourceBundle(i18next.language).datepicker.firstDay : 0),
      format: (i18next.getResourceBundle(i18next.language).datepicker ? i18next.getResourceBundle(i18next.language).datepicker.format : "mmm dd, yyyy"),
      i18n: (i18next.getResourceBundle(i18next.language).datepicker ? i18next.getResourceBundle(i18next.language).datepicker : {}),
      autoClose: true
    });
  }
}

/**
 * Build the user-type checkboxes with their subtypes (#382). The field is hidden (type auto-assigned)
 * when there is no type to choose: 0 active type, or a single active type with no subtype to pick.
 */
function buildUsertypesField() {
  var container = $("#issue-usertypes").empty();
  singleUsertypeId = null;
  if (!usertypesSupported || activeUsertypes.length === 0) {
    $("#issue-usertypes-field").addClass("hide");
    return;
  }
  if (activeUsertypes.length === 1) {
    // Single type: assigned automatically. Show the field only to pick its subtypes, if any.
    var only = activeUsertypes[0];
    singleUsertypeId = only.id;
    var subs = (only.subtypes || []).filter((s) => !s.disable);
    if (subs.length === 0) {
      $("#issue-usertypes-field").addClass("hide");
      return;
    }
    container.append(subtypesBlock(only.id, subs, true));
    $("#issue-usertypes-field").removeClass("hide");
    return;
  }
  // A configured default type is pre-checked for a new observation (not an edit: the prefill ticks the
  // observation's own types afterwards)
  var editing = $("#issue-token").val() !== "";
  activeUsertypes.forEach((t) => {
    var preChecked = !editing && t.isDefault;
    container.append(
      $('<p></p>').append(
        $('<label></label>')
          .append($('<input type="checkbox" class="filled-in" name="issue-usertype">').val(t.id).prop('checked', preChecked))
          .append($('<span></span>').attr('data-i18n', 'usertype-name-' + t.id).text(i18next.t('usertype-name-' + t.id)))
      )
    );
    var subs = (t.subtypes || []).filter((s) => !s.disable);
    if (subs.length > 0) {
      container.append(subtypesBlock(t.id, subs, preChecked));
    }
  });
  $("#issue-usertypes-field").removeClass("hide");
}

/** Checkboxes of a type's subtypes; indented and hidden until the parent type is checked (unless always shown). */
function subtypesBlock(parentId, subs, alwaysShown) {
  var block = $('<div class="usertype-subtypes"></div>').attr('data-parent', parentId);
  if (!alwaysShown) {
    block.addClass('hide');
  }
  subs.forEach((s) => {
    block.append(
      $('<p></p>').append(
        $('<label></label>')
          .append($('<input type="checkbox" class="filled-in" name="issue-usersubtype">').val(s.id).attr('data-parent', parentId))
          .append($('<span></span>').attr('data-i18n', 'usersubtype-name-' + s.id).text(i18next.t('usersubtype-name-' + s.id)))
      )
    );
  });
  return block;
}

// Show/hide a type's subtypes when the type is (un)checked; unchecking clears its subtypes
$("#issue-usertypes").on("change", "input[name='issue-usertype']", function () {
  var block = $("#issue-usertypes .usertype-subtypes[data-parent='" + $(this).val() + "']");
  if (this.checked) {
    block.removeClass("hide");
  } else {
    block.addClass("hide").find("input[name='issue-usersubtype']").prop("checked", false);
  }
});

/** Restrict the proposed user types to those allowed by the chosen category (empty = all), then rebuild. */
function applyCategoryUsertypes() {
  if (!usertypesSupported) {
    return;
  }
  var catid = parseInt($("#issue-cat").val(), 10);
  var allowed = (categoriesMap[catid] && categoriesMap[catid].usertypes) ? categoriesMap[catid].usertypes : [];
  activeUsertypes = (allowed.length === 0)
    ? allActiveUsertypes.slice()
    : allActiveUsertypes.filter((t) => allowed.indexOf(t.id) >= 0);
  buildUsertypesField();
}

/**
 * On a new observation, (re)select the chosen category's end-date default: "Durée par défaut" when the
 * category has one (the field is then omitted so the backend applies it), "Aucune" otherwise. Not on
 * an edit (the stored value is shown instead).
 */
function applyCategoryEndDefault() {
  if (!usertypesSupported || $("#issue-token").val() !== "") {
    return;
  }
  var cat = categoriesMap[parseInt($("#issue-cat").val(), 10)];
  var hasDefault = cat && cat.enddate && cat.enddate.mode !== "none";
  $("#issue-enddate-duration option[value='default']").prop("disabled", !hasDefault);
  setEndDuration(hasDefault ? "default" : "none");
}

$("#issue-enddate-clear").on("click", (e) => {
  e.preventDefault();
  setEndDate(null);
});

// Duration picker (#383): reveal the explicit date picker only for the "Date définie" choice
$("#issue-enddate-duration").on("change", function () {
  toggleCustomEndDate($(this).val() === "custom");
});

/** Show / hide the explicit date picker (used only with the "Date définie" choice). */
function toggleCustomEndDate(show) {
  $("#issue-enddate-custom").toggleClass("hide", !show);
}

/** Set the duration select (reinit Materialize off mobile) and reveal the date picker for "custom". */
function setEndDuration(val) {
  $("#issue-enddate-duration").val(val);
  if (!WE_ARE_ON_A_MOBILE && M.FormSelect.getInstance($("#issue-enddate-duration")[0])) {
    M.FormSelect.init($("#issue-enddate-duration"));
  }
  toggleCustomEndDate(val === "custom");
}

/**
 * Estimated end date for the POST from the duration picker:
 * undefined = omit the field (the backend applies the category default), 0 = none,
 * otherwise a timestamp in ms (now + N days, or the explicit date).
 */
function endEstimatedForSubmit() {
  var sel = $("#issue-enddate-duration").val();
  if (sel === "default") {
    return undefined;
  }
  if (sel === "custom") {
    var cd = getEndDate();
    return (cd && !isNaN(cd.getTime())) ? cd.getTime() : 0;
  }
  var days = parseInt(sel, 10);
  if (!days) {
    return 0;
  }
  var d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

function getEndDate() {
  var val = $("#issue-enddate").val();
  if (!val) {
    return null;
  }
  if ($("#issue-enddate").prop("type") == "date") {
    return new Date(val);
  }
  var d = M.Datepicker.getInstance($("#issue-enddate")).date;
  return d || null;
}
function setEndDate(date) {
  if (!date) {
    $("#issue-enddate").val("");
    return;
  }
  if ($("#issue-enddate").prop("type") == "date") {
    $("#issue-enddate").val(date.getFullYear() + "-" + String("0" + (date.getMonth() + 1)).slice(-2) + "-" + String("0" + (date.getDate())).slice(-2));
  } else {
    M.Datepicker.getInstance($("#issue-enddate")).setDate(date, true);
    M.Datepicker.getInstance($("#issue-enddate")).setInputValue();
  }
}

// Quality of the uploaded JPEG: 1.0 produced needlessly heavy files for no visible gain,
// and photos are now displayed as is (not only through the backend's panel)
const JPEG_QUALITY = 0.9;

// A photo older than this is not located with the phone's current position (issue #128)
const RECENT_PHOTO_MS = 30 * 60 * 1000;
// Set while geolocating the phone because the photo has no GPS position
var photoLocatePending = false;

/**
 * Does the photo still carry camera metadata (maker, model, shooting date)?
 * If so, a missing GPS position was most likely removed by the phone
 * (Android strips it from photos handed to web pages, issue #128).
 */
function hasCameraMetadata(exifObj) {
  var zeroth = exifObj['0th'] || {};
  var exif = exifObj['Exif'] || {};
  return zeroth[piexif.ImageIFD.Make] !== undefined
    || zeroth[piexif.ImageIFD.Model] !== undefined
    || exif[piexif.ExifIFD.DateTimeOriginal] !== undefined;
}

/**
 * "Clear all" button: empty every field, the picture and the position
 */
$("#form-clear").on("click", async function (e) {
  e.preventDefault();
  if (!window.confirm(i18next.t("form-clear-confirm"))) {
    return;
  }
  clearForm();
  M.updateTextFields();
  if (formmap !== undefined) {
    var scope = await vigilo.getScope();
    formmap.fitBounds(scopeBounds(scope));
  }
})

/**
 * Default view of the instance: center and zoom of the scope (map_center_string, map_zoom),
 * with its bounds as fallback
 */
function scopeView(scope) {
  var center = String(scope.map_center_string || "").split(",").map(parseFloat);
  var zoom = parseInt(scope.map_zoom);
  return {
    center: center.length == 2 && center.every((c) => !isNaN(c)) ? center : null,
    zoom: isNaN(zoom) ? null : zoom,
    bounds: scopeBounds(scope)
  };
}

function scopeBounds(scope) {
  return [
    [parseFloat(scope.coordinate_lat_min), parseFloat(scope.coordinate_lon_min)],
    [parseFloat(scope.coordinate_lat_max), parseFloat(scope.coordinate_lon_max)]
  ];
}

/**
 * Picture taken from a nearby Panoramax view: around the observation's position
 * if it is already set, else around the device's position
 */
$("#panoramax-picture").on("click", async function (e) {
  e.preventDefault();
  var scope = await vigilo.getScope();
  var located = formmap !== undefined && formmap.hasLayer(mapmarker);
  var location = resolutionIssue ? [resolutionIssue.lat_float, resolutionIssue.lon_float]
    : located ? [mapmarker.getLatLng().lat, mapmarker.getLatLng().lng] : null;
  openPanoramaxCapture(location, scopeView(scope), (dataUrl, picture, searchLocation) => {
    $("#issue-picture").prop("required", false);
    setPictureSource(i18next.t("panoramax-capture-file"));
    renderImage(dataUrl, false, vigiloconfig.PANORAMAX_CAPTURE_MAX_SIZE);
    if (!resolutionIssue && (formmap === undefined || !formmap.hasLayer(mapmarker))) {
      setFormMapPoint(searchLocation || [picture.lat, picture.lon]);
    }
    // date and time of the Panoramax picture (now if unknown)
    var date = picture.datetime && !isNaN(picture.datetime.getTime()) ? picture.datetime : new Date();
    setDate(date);
    setTime(date.getHours(), date.getMinutes());
    M.updateTextFields();
  });
})

// Where the picture comes from (file name, pasted image, Panoramax view), under the source tiles
function setPictureSource(text) {
  $("#modal-form .picture-source-name").text(text || "");
}

function longToast(key, options) {
  M.toast({ html: i18next.t(key, options), displayLength: 8000 });
}

/**
 * On file change, load image, read date, time and position and generate a rotated image
 */
$("#modal-form input[type=file]").change(function () {
  if (this.files && this.files[0]) {
    setPictureSource(this.files[0].name);
    // Taken right now with the camera button: the phone's position is the photo's position
    loadPicture(this.files[0], this.hasAttribute("capture"), this.id != "issue-picture");
  }
})

/**
 * Paste an image from the clipboard into the form (issue #26), e.g. a photo
 * copied from an image editor. Text pastes are left untouched.
 */
$(document).on("paste", function (event) {
  if (!$("#modal-form").hasClass("open")) {
    return;
  }
  var clipboard = event.originalEvent.clipboardData;
  var image = clipboard ? Array.from(clipboard.files || []).find((f) => f.type.indexOf("image/") == 0) : undefined;
  if (image === undefined) {
    return;
  }
  event.preventDefault();
  setPictureSource(i18next.t("pasted-image"));
  loadPicture(image, false, true);
})

/**
 * Load a picture (file input, camera or clipboard): preview, date/time and position
 * from EXIF, or a fallback explained to the user.
 * notFromMainInput: the required gallery input stays empty, so it must not block submission.
 */
function loadPicture(file, fromCamera, notFromMainInput) {
  if (notFromMainInput) {
    $("#issue-picture").prop("required", false);
  }
  var reader = new FileReader();
  reader.onload = function (e) {

    // Render image preview
    renderImage(e.target.result);

    // Read Exif
    var located = false
    var timestamp = false;
    var photoDate = null;
    var exifObj = {};
    try {
      exifObj = piexif.load(e.target.result);
    } catch (err) {
      // Not a JPEG (PNG, HEIC...) or unreadable EXIF: fallback to geolocation and current time
      console.warn("Unable to read EXIF data", err);
    }
    if (exifObj.GPS != undefined && exifObj.GPS[piexif.GPSIFD.GPSLatitude] !== undefined && exifObj.GPS[piexif.GPSIFD.GPSLongitude] !== undefined) {
      // GPS available : position, date & time
      // Position
      var lat = piexif.GPSHelper.dmsRationalToDeg(exifObj.GPS[piexif.GPSIFD.GPSLatitude], exifObj.GPS[piexif.GPSIFD.GPSLatitudeRef])
      var lon = piexif.GPSHelper.dmsRationalToDeg(exifObj.GPS[piexif.GPSIFD.GPSLongitude], exifObj.GPS[piexif.GPSIFD.GPSLongitudeRef])
      setFormMapPoint([lat, lon])
      located = true;
      if (exifObj.GPS[piexif.GPSIFD.GPSDateStamp] !== undefined && exifObj.GPS[piexif.GPSIFD.GPSTimeStamp] !== undefined) {
        // Date
        var date = new Date(exifObj.GPS[piexif.GPSIFD.GPSDateStamp].split(':').join('-'));
        // Time
        var hours = exifObj.GPS[piexif.GPSIFD.GPSTimeStamp][0][0] / exifObj.GPS[piexif.GPSIFD.GPSTimeStamp][0][1];
        var minutes = exifObj.GPS[piexif.GPSIFD.GPSTimeStamp][1][0] / exifObj.GPS[piexif.GPSIFD.GPSTimeStamp][1][1];
        date.setUTCHours(hours)
        date.setUTCMinutes(minutes)
        if (!isNaN(date.getTime())) {
          setDate(date)
          setTime(date.getHours(), date.getMinutes())
          timestamp = true;
          photoDate = date;
        }
      }
    }
    if (!timestamp && exifObj['Exif'] !== undefined && exifObj['Exif'][piexif.ExifIFD.DateTimeOriginal] !== undefined) {
      // No GPS timestamp : date & time ? (format "YYYY:MM:DD HH:MM:SS")
      var datetime = String(exifObj['Exif'][piexif.ExifIFD.DateTimeOriginal]).split(" ")
      var date = new Date((datetime[0] || "").split(":").join("-"))
      var hm = (datetime[1] || "").split(":")
      date.setHours(hm[0])
      date.setMinutes(hm[1])
      if (!isNaN(date.getTime())) {
        setDate(date)
        setTime(date.getHours(), date.getMinutes())
        timestamp = true;
        photoDate = date;
      }
    }

    if (!located && !resolutionIssue) {
      // No GPS position in the photo: the phone's current position is only
      // relevant if the photo was just taken (issue #128)
      var recent = fromCamera || (photoDate !== null && Math.abs(Date.now() - photoDate.getTime()) < RECENT_PHOTO_MS);
      if (recent) {
        photoLocatePending = true;
        formmap.locate({ enableHighAccuracy: true });
      } else if (hasCameraMetadata(exifObj)) {
        longToast("photo-location-removed");
      } else {
        longToast("photo-no-location");
      }
    }

    if (!timestamp) {
      // Use current time
      var now = new Date();
      setDate(now)
      setTime(now.getHours(), now.getMinutes())
    }


  }
  reader.readAsDataURL(file);
}

function renderImage(src, existing, maxSize) {
  var image = new Image();
  image.crossOrigin = "Anonymous";
  if (existing) {
    // current photo of an edited observation that can't be loaded in the editor: shown as is, kept
    image.onerror = function () {
      if (photoChanged) {
        return;
      }
      $("#picture-preview").empty().append($('<img class="responsive-img" alt="">').attr("src", src))
        .append($('<p class="grey-text"></p>').text(i18next.t("photo-kept")));
    };
  }
  image.onload = function () {
    if (existing && photoChanged) {
      // replaced before the current photo was loaded
      return;
    }
    if (!existing) {
      photoChanged = true;
    }
    var orientation = 0;

    if (typeof src != "string") {
      try {
        var exifObj = piexif.load(src);
        if (exifObj["0th"] !== undefined && exifObj["0th"][piexif.ImageIFD.Orientation] !== undefined) {
          orientation = exifObj["0th"][piexif.ImageIFD.Orientation];
        }
      } catch {}
    }

    var canvas = document.createElement("canvas");

    // pictures from Panoramax are kept at a higher definition than device photos
    var limit = maxSize || vigiloconfig.IMAGE_MAX_SIZE;
    var sx = limit / image.width;
    var sy = limit / image.height;
    var scale = Math.min(sx, sy);


    canvas.width = image.width * scale;
    canvas.height = image.height * scale;
    // read back by the picture editor (undo history)
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    var x = 0;
    var y = 0;
    ctx.save();
    if (orientation == 2) {
      x = -canvas.width;
      ctx.scale(-scale, scale);
    } else if (orientation == 3) {
      x = -canvas.width;
      y = -canvas.height;
      ctx.scale(-scale, -scale);
    } else if (orientation == 4) {
      y = -canvas.height;
      ctx.scale(scale, -scale);
    } else if (orientation == 5) {
      canvas.width = image.height * scale;
      canvas.height = image.width * scale;
      ctx.translate(canvas.width, canvas.height / canvas.width);
      ctx.rotate(Math.PI / 2);
      y = -canvas.width;
      ctx.scale(scale, -scale);
    } else if (orientation == 6) {
      canvas.width = image.height * scale;
      canvas.height = image.width * scale;
      ctx.translate(canvas.width, canvas.height / canvas.width);
      ctx.rotate(Math.PI / 2);
    } else if (orientation == 7) {
      canvas.width = image.height * scale;
      canvas.height = image.width * scale;
      ctx.translate(canvas.width, canvas.height / canvas.width);
      ctx.rotate(Math.PI / 2);
      x = -canvas.height;
      ctx.scale(-scale, scale);
    } else if (orientation == 8) {
      canvas.width = image.height * scale;
      canvas.height = image.width * scale;
      ctx.translate(canvas.width, canvas.height / canvas.width);
      ctx.rotate(Math.PI / 2);
      x = -canvas.height;
      y = -canvas.width;
      ctx.scale(-scale, -scale);
    }
    ctx.drawImage(image, 0, 0, image.width, image.height, x, y, canvas.width, canvas.height);
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);


    $("#picture-preview").empty().append(canvas);
    $("#picture-preview").next().removeClass('hide');
    ImageDrawable($("#picture-preview"))
    $("#picture-preview").off("drawable-change.form").on("drawable-change.form", function () {
      photoChanged = true;
    });


  }
  image.src = src;
}

var formmap, mapmarker;
async function initFormMap() {
  if (formmap !== undefined) {
    formmap.invalidateSize()
    return;
  }

  var scope = await vigilo.getScope();

  formmap = L.map('form-map', {
    fullscreenControl: true,
    fullscreenControlOptions: {
      position: 'topleft'
    }
  }).setView([43.605413, 3.879568], 11);

  formmap.fitBounds([
    [
      parseFloat(scope.coordinate_lat_min),
      parseFloat(scope.coordinate_lon_min)
    ], [
      parseFloat(scope.coordinate_lat_max),
      parseFloat(scope.coordinate_lon_max)
    ]
  ]);

  addBaseLayers(formmap);

  mapmarker = L.marker([0, 0], {
    draggable: true,
    autoPan: true
  }).on('dragend', (e) => {
    setFormMapPoint(mapmarker.getLatLng())
  })

  formmap.on('click locationfound', (e) => { setFormMapPoint(e.latlng) })
  formmap.on('locationfound', (e) => {
    if (photoLocatePending) {
      photoLocatePending = false;
      longToast("photo-location-estimated", { accuracy: Math.round(e.accuracy) });
    }
  })
  formmap.on('locationerror', () => {
    if (photoLocatePending) {
      photoLocatePending = false;
      longToast("geolocation-failed");
    }
  })

  formmap.geocoderCtrl = geocoder({
    position: 'topright',
    defaultMarkGeocode: false,
    // Only suggest addresses inside the instance's zone (otherwise homonymous streets
    // from anywhere in the world are proposed, see issue #121)
    geocoder: geocoders.nominatim({
      geocodingQueryParams: {
        viewbox: [scope.coordinate_lon_min, scope.coordinate_lat_min, scope.coordinate_lon_max, scope.coordinate_lat_max].join(','),
        bounded: 1
      }
    })
  }).on('markgeocode', function (e) {
    setFormMapPoint(e.geocode.center, e.geocode)
  }).on('startgeocode', function () {
    // Text shown when nothing is found, in the current language
    this.options.errorMessage = i18next.t("map-search-no-result");
  }).addTo(formmap)
  translateGeocoder(formmap.geocoderCtrl.getContainer())

  locate({
    locateOptions: {
      enableHighAccuracy: true
    },
    iconElementTag: 'i',
    icon: 'material-icons tiny location_searching',
    iconLoading: 'material-icons tiny',
    drawCircle: false

  }).addTo(formmap)

  // We use materialcss iconw instead of fontawesome
  $("i.location_searching").append('location_searching')

  $("#issue-address").change(() => {
    // Editing the address re-geocodes it to move the point (markgeocode -> setFormMapPoint), even when
    // a point is already placed (e.g. when editing an observation, whose point is set at prefill)
    if (formmap && formmap.geocoderCtrl) {
      formmap.geocoderCtrl._input.value = $("#issue-address").val()
      formmap.geocoderCtrl._geocode()
    }
  });
}



/** Texts of the address search of the map: translated now, and by i18n.js when the language changes */
function translateGeocoder(container) {
  var texts = [
    [".leaflet-control-geocoder-icon", { "aria-label": "map-search", "title": "map-search" }],
    ["input", { "placeholder": "map-search-placeholder" }]
  ];
  texts.forEach(([selector, attrs]) => {
    var element = $(container).find(selector).attr("data-i18n-attr", JSON.stringify(attrs));
    for (var name in attrs) {
      element.attr(name, i18next.t(attrs[name]));
    }
  });
  $(container).find("label").attr("data-i18n", "map-search").text(i18next.t("map-search"));
}

async function setFormMapPoint(latlng, address) {
  // a resolution has no position of its own
  if (formmap === undefined || resolutionIssue) {
    return
  }
  var scope = await vigilo.getScope();
  var bounds_scope = L.latLngBounds([scope.coordinate_lat_min, scope.coordinate_lon_min], [scope.coordinate_lat_max, scope.coordinate_lon_max])

  if (!bounds_scope.contains(latlng)) {
    // Outside !
    alert("La localisation doit se trouver dans la zone géographique choisie.");
    return
  }

  formmap.setView(latlng, 18);
  mapmarker.setLatLng(latlng).addTo(formmap)
  if (address !== undefined) {
    $("#issue-address").val(addressFormat(address))
    M.updateTextFields();
  } else {
    //Reversegeocoding
    formmap.geocoderCtrl.options.geocoder.reverse(mapmarker.getLatLng(), formmap.options.crs.scale(formmap.getZoom())).then(function (result) {
      if (result.length > 0) {
        $("#issue-address").val(addressFormat(result[0]))
        M.updateTextFields();
      }
    })
  }
}



function addressFormat(address) {
  if (typeof address == "object") {
    return `${address.properties.address.road || address.properties.address.pedestrian || address.properties.address.footway || ''}, ${address.properties.address.village || address.properties.address.town || address.properties.address.city}`
  }
  return address
}

function getDate() {
  if ($("#issue-date").prop("type") == "date") {
    // Browser default (mobile devices)
    return new Date($("#issue-date").val());
  } else {
    // Materializecss picker
    return M.Datepicker.getInstance($("#issue-date")).date;
  }
}
function getTime() {
  if ($("#issue-time").prop("type") == "time") {
    // Browser default (mobile devices)
    return $("#issue-time").val().split(":");
  } else {
    // Materializecss picker
    return [M.Timepicker.getInstance($("#issue-time")).hours,
    M.Timepicker.getInstance($("#issue-time")).minutes]
  }

}
function setDate(date) {
  if ($("#issue-date").prop("type") == "date") {
    // Browser default (mobile devices)
    $("#issue-date").val(date.getFullYear() + "-" + String("0" + (date.getMonth() + 1)).slice(-2) + "-" + String("0" + (date.getDate())).slice(-2));
  } else {
    // Materializecss picker
    M.Datepicker.getInstance($("#issue-date")).setDate(date, true);
    M.Datepicker.getInstance($("#issue-date")).setInputValue();
  }

}
function setTime(hours, minutes) {
  if ($("#issue-time").prop("type") == "time") {
    // Browser default (mobile devices)
    $("#issue-time").val(String("0" + hours).slice(-2) + ":" + String("0" + minutes).slice(-2));
  } else {
    // Materializecss picker
    M.Timepicker.getInstance($("#issue-time")).hours = hours;
    M.Timepicker.getInstance($("#issue-time")).minutes = minutes;
    M.Timepicker.getInstance($("#issue-time")).done()
  }
}

/**
 * On submit, prepare data and send
 */
$("#modal-form form").submit((e) => {


  var data = {};
  data.token = $("#issue-token").val();
  data.comment = $("#issue-comment").val();
  data.version = vigiloconfig.VERSION;
  data.time = getDate()
  var time = getTime()
  if (!(data.time instanceof Date) || isNaN(data.time.getTime())) {
    M.toast({html: i18next.t('date-required'), classes: "red"})
    e.preventDefault();
    return
  }
  data.time.setHours(time[0])
  data.time.setMinutes(time[1])
  data.time = data.time.getTime()
  // Same limits as the backend (>= 0.0.44): camera or phone with a wrong clock. Old observations stay editable.
  if (!data.token && (data.time < Date.UTC(2000, 0, 1) || data.time > Date.now() + 24 * 3600 * 1000)) {
    M.toast({html: i18next.t('date-invalid'), classes: "red"})
    e.preventDefault();
    return
  }

  var isResolution = resolutionIssue !== null;
  var resolvedToken = isResolution ? resolutionIssue.token : null;
  var sentDraftId = isResolution ? null : currentDraftId;

  if (isResolution){
    data.tokenlist = selectedRelatedTokens().join(',');
    if (data.tokenlist.length == 0){
      M.toast({html: i18next.t('solved-reports-required'), classes: "red"})
      $("#related-issues").addClass("invalid");
      e.preventDefault();
      return
    }
  } else {
    if (!formmap || !formmap.hasLayer(mapmarker)) {
      M.toast({html: i18next.t('location-required'), classes: "red"})
      e.preventDefault();
      return
    }
    data.scope = vigiloconfig.getInstance().scope;
    data.coordinates_lat = mapmarker.getLatLng().lat;
    data.coordinates_lon = mapmarker.getLatLng().lng;
    data.explanation = $("#issue-explanation").val();
    data.categorie = parseInt($("#issue-cat").val());
    data.address = $("#issue-address").val();

    // User types (#382): mandatory when several active, auto-assigned when a single one, field
    // hidden (and omitted) on instances without user types
    var chosenTypes = [];
    if (singleUsertypeId !== null) {
      data.usertypes = String(singleUsertypeId);
      chosenTypes = [String(singleUsertypeId)];
    } else if (usertypesSupported && activeUsertypes.length > 1) {
      chosenTypes = $("#issue-usertypes input[name='issue-usertype']:checked").map(function () { return $(this).val(); }).get();
      if (chosenTypes.length === 0) {
        M.toast({ html: i18next.t('usertype-required'), classes: "red" });
        $("#issue-usertypes-field").addClass("invalid");
        e.preventDefault();
        return;
      }
      data.usertypes = chosenTypes.join(',');
    }
    // Subtypes (#382, backend >= 0.0.43): only those whose parent type is among the chosen types
    if (usertypesSupported && chosenTypes.length > 0) {
      var subs = $("#issue-usertypes input[name='issue-usersubtype']:checked")
        .filter(function () { return chosenTypes.indexOf($(this).attr('data-parent')) >= 0; })
        .map(function () { return $(this).val(); }).get();
      if (subs.length > 0) {
        data.usersubtypes = subs.join(',');
      }
    }
    // Estimated end date (#383): duration picker. "default" omits the field so the backend applies
    // the category default; otherwise a concrete timestamp (0 clears it).
    if (usertypesSupported) {
      var endVal = endEstimatedForSubmit();
      if (endVal !== undefined) {
        data.end_estimated = endVal;
      }
    }
  }
  $("#issue-usertypes-field").removeClass("invalid");
  $("#related-issues").removeClass("invalid");
  // New observation or resolution: a photo is required (loaded in the editor)
  var editing = data.token !== "";
  if (!editing && $("#picture-preview canvas").length == 0) {
    M.toast({html: i18next.t('photo-required'), classes: "red"})
    e.preventDefault();
    return
  }
  var modalLoader = M.Modal.getInstance($("#modal-form-loader"))
  modalLoader.open()

  var key;
  if (LocalDataManager.isModerator()) {
    key = LocalDataManager.getModeratorKey();
  }

  var firstStep;

  if (isResolution){
    firstStep = vigilo.createResolution(data);
  } else {
    firstStep = vigilo.createIssue(data, key);
  }
  
  var createdToken = null;
  firstStep
    .then((createResponse) => {
      if (createResponse.status != 0 && createResponse.token == undefined) {
        throw (createResponse.error || createResponse.message || JSON.stringify(createResponse))
      }

      // Store secretId
      if (key === undefined) {
        LocalDataManager.setTokenSecretId(createResponse.token, createResponse.secretid);
      }

      createdToken = createResponse.token;
      $("#modal-form-loader .determinate").css("width", "50%");
      if (editing && !photoChanged) {
        // same photo: not sent again (no new JPEG compression of the original)
        return;
      }
      var jpegb64 = $("#picture-preview canvas")[0].toDataURL("image/jpeg", JPEG_QUALITY).split(",")[1];
      // the moderator key lets the photo of an approved observation be replaced
      return vigilo.addImage(createResponse.token, createResponse.secretid, jpegb64, isResolution, key)
    })
    .then(async () => {
      $("#modal-form-loader .determinate").css("width", "100%");
      // the draft became an observation
      if (sentDraftId !== null) {
        deleteDraft(sentDraftId).catch(() => {});
      }
      // Refresh the list and map in place instead of reloading the whole app.
      // The issue cache is cleared first, so a just-created observation shows up where
      // the instance serves non-approved ones (backend vigilo_shownonapproved).
      var tokenToShow = isResolution ? resolvedToken : createdToken;
      clearForm();
      M.Modal.getInstance($("#modal-form-loader")).close();
      M.Modal.getInstance($("#modal-form")).close();
      vigilo.clearIssueCache();
      list.cleanIssues();
      map.cleanIssues();
      await list.displayIssues(30);
      await map.displayIssues(true);
      // Open the observation just posted (its detail also updates the URL token)
      if (tokenToShow) {
        await list.viewIssue(tokenToShow);
      }
    })
    .catch((e) => {
      // Show the error and let the user go back to the form to fix it (issue #86)
      $("#modal-form-loader .form-error").remove();
      $("#modal-form-loader .modal-content").append(
        $('<div class="form-error"></div>')
          .append(errorCard(e))
          .append($('<a class="btn waves-effect waves-light"></a>')
            .text(i18next.t("back-to-form"))
            .on('click', () => {
              $("#modal-form-loader .form-error").remove();
              $("#modal-form-loader .determinate").css("width", "10%");
              M.Modal.getInstance($("#modal-form-loader")).close();
            })))
    })

  e.preventDefault();
})



export async function init() {
  try {
    // Fill category select
    var cats = await vigiloconfig.getCategories();
    categoriesMap = cats;
    for (var i in cats) {
      // Disabled categories are never proposed for a new/edited observation (an observation
      // already filed in a disabled category is re-added at edit prefill so it stays selected).
      if (cats[i].disable == false) {
        $("#issue-cat").append($("<option>").attr({ "data-i18n": "category-name-" + i, value: i }).text(i18next.t("category-name-" + i)))
      }
    }

    // User types (#382) and estimated end date (#383): backend >= 0.0.42 only
    var usertypesMap = await vigiloconfig.getUsertypes();
    usertypesSupported = usertypesMap !== null;
    allActiveUsertypes = usertypesSupported
      ? Object.keys(usertypesMap).map((k) => usertypesMap[k]).filter((t) => !t.disable).sort((a, b) => (a.order - b.order) || (a.id - b.id))
      : [];
    activeUsertypes = allActiveUsertypes.slice();
    buildUsertypesField();
    if (usertypesSupported) {
      $("#issue-enddate-field").removeClass("hide");
      // Update the proposed types and the end-date default when the category changes (delegated so it
      // survives Materialize's FormSelect re-init, which rebuilds the select)
      $(document).on("change", "#issue-cat", function () {
        var catid = parseInt($("#issue-cat").val(), 10);
        // Ignore the synthetic "change" FormSelect.init fires for the same category (it would rebuild
        // the field and clear an edit's pre-checked types); act only on a real category change.
        if (catid === appliedCat) {
          return;
        }
        appliedCat = catid;
        applyCategoryUsertypes();
        applyCategoryEndDefault();
      });
    }

    initRelatedIssues();
    M.Modal.init($("#modal-form"));
    M.Modal.init($("#modal-form-loader"))

    if (!WE_ARE_ON_A_MOBILE) {
      M.Timepicker.init($("#issue-time"), {
        container: 'body',
        autoClose: true,
        twelveHour: false,
        i18n: {
          'cancel': i18next.t("cancel"),
          'done': i18next.t("ok")
        },
        onCloseEnd: () => {
          $("#issue-cat").focus()
        }
      });
      M.FormSelect.init($("#issue-cat"))
      M.FormSelect.init($("#issue-enddate-duration"))
      $(".paste-hint").removeClass('hide')
    } else {
      // Use browser default inputs on mobile
      $(".camera-capture").removeClass('hide')
      $("#issue-cat").addClass('browser-default')
      $("#issue-enddate-duration").addClass('browser-default')
      $("#issue-date").attr('type', 'date');
      $("#issue-time").attr('type', 'time');
      $("#issue-enddate").attr('type', 'date');
    }

  } catch (e) {
    $("#issues .cards-container").empty().append(errorCard(e));
  }
}
