/**
 * Clicks of the generated HTML: an element with data-action="<name>" (and data-token, data-status,
 * data-lang...) runs the action of the same name. No inline handler (onclick="..."): the
 * Content-Security-Policy of the page refuses them (see webpack/csp-plugin.js).
 */
import $ from 'jquery';

const ACTIONS = {
  "view-issue": (d) => window.viewIssue(d.token),
  "start-form": (d) => window.startForm(d.token),
  "start-resolution": (d) => window.startResolution(d.token),
  "center-on-issue": (d) => window.centerOnIssue(d.token),
  "delete-issue": (d) => window.deleteIssue(d.token),
  // only defined for a moderator (see moderator.js)
  "moderate": (d) => window.moderate && window.moderate(d.token, d.status),
  "show-similar": () => {
    $("#modal-issue .issue-tab").first().trigger("click");
    document.querySelector("#modal-issue .similar-issues").scrollIntoView({ behavior: "smooth" });
  },
  // true: follow the link
  "share-issue": (d, link) => window.shareIssue(link),
  "set-lang": (d) => window.setLang(d.lang)
};

$(document).on("click", "[data-action]", function (e) {
  var action = ACTIONS[this.dataset.action];
  if (action && action(this.dataset, this) !== true) {
    e.preventDefault();
  }
});
