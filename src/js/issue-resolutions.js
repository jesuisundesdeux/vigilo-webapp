/**
 * "Follow-up" tab of the observation window (#388): resolutions of the observation, with the
 * history of their status, the other observations concerned, and the photo once validated.
 * Backend >= 0.0.44 (get_resolutions.php); no tab with an older one, or without a resolution.
 */
import $ from 'jquery';
import i18next from 'i18next';
import * as vigilo from './vigilo-api';
import { escapeHtml, safeToken } from './utils';
import { openPhotoViewer } from './photo-viewer';

const STATUSES = {
  1: { cls: "resolved", icon: "done_all", key: "status-resolved" },
  2: { cls: "taked", icon: "info", key: "status-taked" },
  3: { cls: "inprogress", icon: "hourglass_empty", key: "status-inprogress" },
  4: { cls: "done", icon: "done", key: "status-done" }
};
const UNKNOWN = { cls: "open", icon: "radio_button_unchecked", key: "status-unresolved" };

const t = (key) => `<span data-i18n="${key}">${escapeHtml(i18next.t(key))}</span>`;

function dateText(time, withHour) {
  var date = new Date(time * 1000);
  var lang = i18next.language.split("_")[0];
  return escapeHtml(withHour ? date.toLocaleString(lang, { dateStyle: "long", timeStyle: "short" }) : date.toLocaleDateString(lang));
}

function stepHtml(step, index, steps) {
  var status = STATUSES[step.status] || UNKNOWN;
  return `<li class="resolution-step resolution-step-${status.cls}${index == steps.length - 1 ? " current" : ""}">
      <span class="resolution-step-icon"><i class="material-icons" aria-hidden="true">${status.icon}</i></span>
      <span class="resolution-step-text"><strong>${t(status.key)}</strong><time>${dateText(step.time, true)}</time></span>
    </li>`;
}

function observationHtml(token, issues) {
  token = safeToken(token);
  var issue = issues.find((i) => i.token == token);
  // not in the loaded list (e.g. resolved long ago): its panel and its token
  var thumb = issue ? issue.img_thumb : vigilo.panelUrl(token, 150);
  var title = issue ? i18next.t("category-name-" + issue.categorie) + " – " + (issue.address || "") : token;
  var caption = issue ? dateText(issue.date_obj.getTime() / 1000) : token;
  return `<a href="#!" class="similar-issue" data-action="view-issue" data-token="${token}" title="${escapeHtml(title)}">`
    + `<img src="${escapeHtml(thumb)}" data-fallback="${escapeHtml(vigilo.panelUrl(token, 150))}" loading="lazy" alt="${token}">`
    + `<span class="similar-issue-caption">${caption}</span></a>`;
}

function resolutionHtml(resolution, token, issues) {
  var history = Array.isArray(resolution.history) && resolution.history.length
    ? resolution.history : [{ status: resolution.status, time: resolution.time }];
  var others = (Array.isArray(resolution.observations) ? resolution.observations : []).filter((o) => o != token);
  var photo = "";
  // the backend only gives the photo of a validated resolution: checked here too
  if (resolution.status == 1 && resolution.photo) {
    var src = vigilo.resolutionPhotoUrl(safeToken(resolution.photo));
    photo = `<div class="resolution-photo-block">
        <h6 class="issue-label">${t("resolution-photo")}</h6>
        <img class="resolution-photo" src="${escapeHtml(src)}" data-fallback="" alt="${escapeHtml(i18next.t("resolution-photo"))}" role="button" tabindex="0">
      </div>`;
  }
  return `<section class="resolution">
    <div class="resolution-layout${photo ? " with-photo" : ""}">
      <div class="resolution-follow">
        <h6 class="issue-label">${t("resolution-history")}</h6>
        <ol class="resolution-steps">${history.map(stepHtml).join("")}</ol>
        ${resolution.comment ? `<h6 class="issue-label">${t("resolution-comment")}</h6>
        <p class="resolution-comment">${escapeHtml(resolution.comment)}</p>` : ""}
      </div>
      ${photo}
    </div>
    ${others.length ? `<h6 class="resolution-others-title">${t("resolution-others")} <span class="similar-issues-count">${others.length}</span></h6>
    <p class="similar-issues-hint grey-text">${t("resolution-others-hint")}</p>
    <div class="similar-issues-grid">${others.map((o) => observationHtml(o, issues)).join("")}</div>` : ""}
  </section>`;
}

function selectTab(tab) {
  var tabs = $("#modal-issue .issue-tab");
  tabs.each(function () {
    var selected = this === tab;
    $(this).attr({ "aria-selected": String(selected), tabindex: selected ? "0" : "-1" });
    $("#" + $(this).attr("aria-controls")).prop("hidden", !selected);
  });
  $("#modal-issue .modal-content").scrollTop(0);
}

/** Fill the tab of the observation shown in the window, and show the tabs if it has a resolution */
export async function showResolutions(issue, issues) {
  if (issue.approved != 1) {
    return;
  }
  var tabs = $("#modal-issue .issue-tabs");
  var resolutions = await vigilo.getResolutions(issue.token);
  // another observation may have been opened meanwhile
  if (resolutions.length == 0 || !document.contains(tabs[0])) {
    return;
  }
  $("#issue-panel-follow").html(resolutions.map((r) => resolutionHtml(r, issue.token, issues)).join(""));
  tabs.prop("hidden", false);
}

$(document).on("click", "#modal-issue .issue-tab", function () {
  selectTab(this);
}).on("keydown", "#modal-issue .issue-tab", function (e) {
  if (e.key == "ArrowLeft" || e.key == "ArrowRight") {
    e.preventDefault();
    // two tabs: both arrows go to the other one
    $(this).siblings(".issue-tab").trigger("click").trigger("focus");
  }
}).on("click keydown", "#modal-issue .resolution-photo", function (e) {
  if (this.classList.contains("photo-missing") || (e.type == "keydown" && e.key != "Enter" && e.key != " ")) {
    return;
  }
  e.preventDefault();
  openPhotoViewer(this.currentSrc || this.src, this.alt);
});
