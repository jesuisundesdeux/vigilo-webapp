import * as vigiloconfig from './vigilo-config';
import * as vigilo from './vigilo-api';
import errorCard from '../html/error';
import dataManager, { filterIssues, issueStatus, periodStart } from './dataManager';
import LocalDataManager from './localDataManager';
import i18next from 'i18next';
import { escapeHtml, flatString } from './utils';

const MODAL = "#modal-filters";
// Groups built from the instance: shown as a drop-down list from this number of values, and with
// a search field from the second one
const DROPDOWN_FROM = 7;
const SEARCH_FROM = 10;

function chip(name, value, label, color, checked) {
	var dot = color ? `<i class="chip-dot" style="background:${escapeHtml(color)}"></i>` : "";
	return `<label><input type="checkbox" name="${name}" value="${escapeHtml(value)}"${checked ? ' checked="checked"' : ''} />`
		+ `<span>${dot}<span class="filter-label"${label.i18n ? ` data-i18n="${escapeHtml(label.i18n)}"` : ''}>${escapeHtml(label.text)}</span><small class="chip-count"></small></span></label>`;
}

/** Turns the chips of a group into a drop-down list with checkboxes, when there are many of them */
function makeDropdown(id) {
	var group = $(MODAL + " #" + id);
	var options = group.find(".filter-chips");
	var size = options.children().length;
	if (size < DROPDOWN_FROM) {
		return;
	}
	var title = group.find("h6 > span").first().attr("id", id + "-title");
	var button = $(`<button type="button" class="filter-dropdown-btn" aria-expanded="false" aria-controls="${id}-panel" aria-labelledby="${id}-title ${id}-value">`
		+ `<span class="filter-dropdown-value" id="${id}-value"></span><small class="filter-dropdown-count"></small>`
		+ `<i class="material-icons" aria-hidden="true">expand_more</i></button>`);
	var panel = $(`<div class="filter-dropdown-panel" id="${id}-panel" role="group" aria-labelledby="${title.attr("id")}" hidden></div>`);
	options.removeClass("filter-chips").addClass("filter-options").before(button);
	panel.insertAfter(button).append(options);
	if (size >= SEARCH_FROM) {
		var search = $(`<input type="search" autocomplete="off" data-i18n-attr='{"placeholder": "filters-search", "aria-label": "filters-search"}' />`)
			.attr({ placeholder: i18next.t("filters-search"), "aria-label": i18next.t("filters-search") })
			.on("input", () => searchOptions(group));
		panel.prepend($('<div class="filter-search"><i class="material-icons" aria-hidden="true">search</i></div>').append(search),
			$('<p class="filter-no-result" data-i18n="filters-no-result" hidden></p>').text(i18next.t("filters-no-result")));
	}
	group.removeClass("filter-group-wide").addClass("filter-dropdown");
	button.on("click", () => {
		var open = panel.prop("hidden");
		closeDropdowns();
		if (open) {
			panel.prop("hidden", false);
			button.attr("aria-expanded", "true");
			panel[0].scrollIntoView({ block: "nearest" });
		}
	});
	// Escape closes the list, not the whole window
	group[0].addEventListener("keydown", (e) => {
		if (e.key == "Escape" && !panel.prop("hidden")) {
			e.stopPropagation();
			e.preventDefault();
			closeDropdowns();
			button.trigger("focus");
		}
	});
}

function closeDropdowns() {
	$(MODAL + " .filter-dropdown").each(function () {
		$(this).find(".filter-dropdown-panel").prop("hidden", true);
		$(this).find(".filter-dropdown-btn").attr("aria-expanded", "false");
		if ($(this).find("input[type=search]").val()) {
			$(this).find("input[type=search]").val("");
			searchOptions($(this));
		}
	});
}

/** Only shows the values containing the searched text (without case nor accents) */
function searchOptions(group) {
	var text = flatString(group.find("input[type=search]").val());
	var found = 0;
	group.find(".filter-options label").each(function () {
		var match = flatString($(this).find(".filter-label").text()).indexOf(text) != -1;
		$(this).prop("hidden", !match);
		found += match ? 1 : 0;
	});
	group.find(".filter-no-result").prop("hidden", found > 0);
}

/** Text of the closed lists: everything, nothing, or the names of the checked values */
function refreshDropdowns() {
	$(MODAL + " .filter-dropdown").each(function () {
		var all = $(this).find(".filter-options input");
		var checked = all.filter(":checked");
		var partial = checked.length > 0 && checked.length < all.length;
		$(this).find(".filter-dropdown-value").text(partial
			? $.map(checked, (i) => $(i).parent().find(".filter-label").text()).join(", ")
			: i18next.t(checked.length ? "filters-everything" : "filters-nothing"));
		$(this).find(".filter-dropdown-count").text(partial ? checked.length + " / " + all.length : "");
		$(this).toggleClass("filtered", checked.length < all.length);
	});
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

		["categories-select", "usertypes-select", "city-select"].forEach(makeDropdown);
		// A click elsewhere closes the open list
		$(MODAL).on("click", (e) => {
			if (!$(e.target).closest(".filter-dropdown").length) {
				closeDropdowns();
			}
		});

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

		// "All / none" link of each group, and the number of matching observations
		function refresh() {
			$(MODAL + " [data-toggle-group]").each(function () {
				var all = $(this).find("input[type=checkbox]");
				var allChecked = all.filter(":checked").length == all.length;
				$(this).find(".filter-toggle").text(i18next.t(allChecked ? "filters-none" : "filters-all"));
			});
			refreshDropdowns();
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
		$("#filters-reset").on("click", function (e) {
			e.preventDefault();
			$(MODAL + " [data-toggle-group] input[type=checkbox]").prop("checked", true);
			$(MODAL + " input[name=owner]").prop("checked", false);
			$(MODAL + " input[name=age][value=all]").prop("checked", true);
			$(MODAL + " input[name=comment]").val("");
			refresh();
		});

		M.Modal.init($(MODAL));
		M.Modal.getInstance($(MODAL)).options.onOpenStart = refresh;
		M.Modal.getInstance($(MODAL)).options.onCloseStart = function () {
			closeDropdowns();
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
