import * as vigiloconfig from './vigilo-config';
import * as vigilo from './vigilo-api';
import errorCard from '../html/error';
import dataManager, { filterIssues, issueStatus, periodStart } from './dataManager';
import LocalDataManager from './localDataManager';
import i18next from 'i18next';
import { escapeHtml } from './utils';

const MODAL = "#modal-filters";

function chip(name, value, label, color, checked) {
	var dot = color ? `<i class="chip-dot" style="background:${escapeHtml(color)}"></i>` : "";
	return `<label><input type="checkbox" name="${name}" value="${escapeHtml(value)}"${checked ? ' checked="checked"' : ''} />`
		+ `<span>${dot}<span${label.i18n ? ` data-i18n="${label.i18n}"` : ''}>${escapeHtml(label.text)}</span><small class="chip-count"></small></span></label>`;
}

export async function init() {
	try {
		var cats = await vigiloconfig.getCategories();
		var issues = await vigilo.getIssues();

		// Categories (the disabled ones only if observations use them)
		var used = countIssue(issues, "categorie", Object.keys(cats));
		for (var i in cats) {
			if (cats[i].disable && !used[i]) {
				continue;
			}
			$(MODAL + " #categories-select .filter-chips")
				.append(chip("categories", i, { i18n: "category-name-" + i, text: i18next.t("category-name-" + i) }, cats[i].color, true));
		}
		addCount("categories", used);

		// User types (#382, backend >= 0.0.42): filter shown only when several types are active
		var usertypesMap = await vigiloconfig.getUsertypes();
		var activeUsertypes = usertypesMap == null ? [] : Object.keys(usertypesMap)
			.map((k) => usertypesMap[k]).filter((t) => !t.disable).sort((a, b) => (a.order - b.order) || (a.id - b.id));
		if (activeUsertypes.length > 1) {
			activeUsertypes.forEach((t) => {
				$(MODAL + " #usertypes-select .filter-chips")
					.append(chip("usertypes", t.id, { i18n: "usertype-name-" + t.id, text: i18next.t("usertype-name-" + t.id) }, null, true));
			});
			addCount("usertypes", countUsertypes(issues, activeUsertypes.map((t) => t.id)));
			$(MODAL + " #usertypes-select").removeClass("hide");
		} else {
			$(MODAL + " #usertypes-select").remove();
		}

		// Estimated end date (#383): filter shown only when the instance supports it
		if (usertypesMap !== null) {
			addCount("endrange", countBy(issues, (issue) => {
				if (!(issue.end_estimated > 0)) { return "none"; }
				return issue.end_estimated * 1000 < Date.now() ? "overdue" : "upcoming";
			}));
			$(MODAL + " #endrange-select").removeClass("hide");
		} else {
			$(MODAL + " #endrange-select").remove();
		}

		// Cities of the scope
		var scope = await vigilo.getScope();
		var cities = (scope.cities || []).sort((a, b) => parseInt(b.population) - parseInt(a.population))
		if (cities && cities.length > 0 && issues.length && issues[0].cityname !== undefined) {
			for (var i in cities) {
				$(MODAL + " #city-select .filter-chips").append(chip("city", cities[i].name, { text: cities[i].name }, null, true));
			}
			addCount("city", countIssue(issues, "cityname", cities.map(c => c.name)));
		} else {
			$(MODAL + " #city-select").remove()
		}

		addCount("status", countBy(issues, issueStatus));
		addCount("age", countIssueAge(issues));
		addCount("hour", countBy(issues, (issue) => {
			var hour = issue.date_obj.getHours();
			return (hour >= 6 && hour <= 12) ? "morning" : ((hour >= 13 && hour <= 19) ? "afternoon" : "night");
		}));
		addCount("dow", countBy(issues, (issue) => [0, 6].indexOf(issue.date_obj.getDay()) == -1 ? "worked" : "weekend"));
		addCount("owner", { me: issues.filter((item) => LocalDataManager.getTokenSecretId(item.token) != undefined).length });

		$(MODAL + " input[name=comment]").val(dataManager.comment);

		function readFilters() {
			return {
				categories: checkedValues("categories"),
				usertypes: checkedValues("usertypes"),
				endrange: checkedValues("endrange"),
				dow: checkedValues("dow"),
				hour: checkedValues("hour"),
				onlyme: $(MODAL + " input[name=owner]").is(":checked"),
				comment: $(MODAL + " input[name=comment]").val(),
				status: checkedValues("status"),
				age: $(MODAL + " input[name=age]:checked").val() || "all",
				cities: checkedValues("city"),
			};
		}

		// "All / none" link of each group, the multiselect summaries, and the number of matching observations
		function refresh() {
			$(MODAL + " [data-toggle-group]").each(function () {
				var all = $(this).find("input[type=checkbox]");
				var allChecked = all.filter(":checked").length == all.length;
				$(this).find(".filter-toggle").text(i18next.t(allChecked ? "filters-none" : "filters-all"));
			});
			$(MODAL + " .filter-ms").each(function () { updateMsSummary(this); });
			var n = filterIssues(issues, readFilters()).length;
			$("#filters-summary").text(i18next.t("filters-count", { count: n }));
		}

		$(MODAL).on("change", "input", refresh);
		$(MODAL + " input[name=comment]").on("input", refresh);
		$(MODAL + " .filter-toggle").on("click", function (e) {
			e.preventDefault();
			var all = $(this).closest("[data-toggle-group]").find("input[type=checkbox]");
			all.prop("checked", all.filter(":checked").length != all.length);
			refresh();
		});

		// Searchable multiselect: the field is a search box (summary shown as placeholder)
		// that reveals the options below and filters them as you type.
		function msFilter(input) {
			var query = normalizeText($(input).val());
			var ms = $(input).closest(".ms");
			var shown = 0;
			ms.find(".ms-options label").each(function () {
				var match = normalizeText($(this).text()).indexOf(query) != -1;
				$(this).toggleClass("hide", !match);
				if (match) { shown++; }
			});
			ms.find(".ms-empty").toggleClass("hide", shown > 0);
		}
		$(MODAL + " .ms-input").on("focus input", function () {
			$(this).closest(".ms").addClass("open");
			msFilter(this);
		});
		$(MODAL + " .ms-caret").on("click", function (e) {
			e.preventDefault();
			var ms = $(this).closest(".ms").toggleClass("open");
			if (ms.hasClass("open")) { ms.find(".ms-input").trigger("focus"); }
		});
		// Keep the panel open while clicking its options; close only when focus leaves the control
		$(MODAL).on("focusout", ".ms", function (e) {
			var ms = this;
			setTimeout(function () {
				if (!$(ms).is(":hover") && !$.contains(ms, document.activeElement)) {
					$(ms).removeClass("open");
				}
			}, 0);
		});

		$("#filters-reset").on("click", function (e) {
			e.preventDefault();
			$(MODAL + " [data-toggle-group] input[type=checkbox]").prop("checked", true);
			$(MODAL + " input[name=owner]").prop("checked", false);
			$(MODAL + " input[name=age][value=all]").prop("checked", true);
			$(MODAL + " input[name=comment]").val("");
			// Clear the multiselect search fields and reveal every option again
			$(MODAL + " .ms-input").val("");
			$(MODAL + " .ms-options label").removeClass("hide");
			$(MODAL + " .ms-empty").addClass("hide");
			refresh();
		});

		M.Modal.init($(MODAL));
		M.Modal.getInstance($(MODAL)).options.onOpenStart = refresh;
		M.Modal.getInstance($(MODAL)).options.onCloseStart = function () {
			dataManager.setFilter(readFilters());
		}

		refresh();

	} catch (e) {
		$("#issues .cards-container").empty().append(errorCard(e));
	}
}

/**
 * Applies filters (same format as dataManager.filters()) and checks the boxes of the filter
 * window accordingly ([] = every box of the group, ["-"] = none): moderators' shortcut.
 */
export function applyFilters(filters) {
	["categories", "usertypes", "endrange", "dow", "hour", "status", "city"].forEach((name) => {
		var values = filters[name == "city" ? "cities" : name] || [];
		$(MODAL + " input[name=" + name + "]").each(function () {
			$(this).prop("checked", values.length == 0 || values.indexOf($(this).val()) != -1);
		});
	});
	$(MODAL + " input[name=owner]").prop("checked", !!filters.onlyme);
	$(MODAL + " input[name=age][value='" + (filters.age || "all") + "']").prop("checked", true);
	$(MODAL + " input[name=comment]").val(filters.comment || "");
	dataManager.setFilter(filters);
}

/**
 * Checked values of a filter group, or [] (= no filtering) when every box is checked,
 * so that issues whose city/category is missing from the instance configuration stay visible.
 * The dow / hour values are expanded by the data manager ("-" matches nothing).
 */
function checkedValues(name) {
	var all = $(MODAL + " input[name=" + name + "]");
	var checked = all.filter(":checked");
	if (checked.length == all.length) {
		return [];
	}
	if (checked.length == 0) {
		// nothing checked: nothing matches
		return ["-"];
	}
	return $.map(checked, (i) => $(i).val());
}

// Lower-cased and accent-stripped, for an accent-insensitive option search
function normalizeText(text) {
	return (text || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
}

// Multiselect field label: "all", "none" or the number of selected options
function updateMsSummary(section) {
	var boxes = $(section).find(".ms-options input[type=checkbox]");
	var checked = boxes.filter(":checked").length;
	var text;
	if (checked == boxes.length) {
		text = i18next.t("ms-all");
	} else if (checked == 0) {
		text = i18next.t("ms-none");
	} else {
		text = i18next.t("ms-count", { count: checked });
	}
	// The selection summary is shown as the search field's placeholder
	$(section).find(".ms-input").attr("placeholder", text);
}

function countIssue(issues, attr, keys) {
	var count = {}
	keys.forEach(element => {
		count[element] = 0;
	});
	issues.forEach((issue) => {
		if (count[issue[attr]] !== undefined) {
			count[issue[attr]]++;
		}
	});
	return count;
}

// Issues carrying each user-type id (an issue counts for each of its types)
function countUsertypes(issues, ids) {
	var count = {};
	ids.forEach((id) => { count[id] = 0; });
	issues.forEach((issue) => {
		(issue.usertypes || []).forEach((id) => {
			if (count[id] !== undefined) {
				count[id]++;
			}
		});
	});
	return count;
}

function countBy(issues, key) {
	var count = {};
	issues.forEach((issue) => {
		var k = key(issue);
		count[k] = (count[k] || 0) + 1;
	});
	return count;
}

function countIssueAge(issues) {
	var count = {};
	$(MODAL + " input[name=age]").each(function () {
		var start = periodStart($(this).val());
		count[$(this).val()] = issues.filter((issue) => start === null || issue.date_obj >= start).length;
	});
	return count;
}

function addCount(name, count) {
	$(MODAL + " input[name='" + name + "']").each(function () {
		var value = count[$(this).val()] || 0;
		$(this).parent().find(".chip-count").text(value);
	});
}
