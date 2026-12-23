import i18next from 'i18next';
import M from '@materializecss/materialize';
import localDataManager from './localDataManager';
import * as vigiloconfig from './vigilo-config';

const LANGUAGES = {
    "fr_FR": "🇫🇷 Français",
    "en_US": "🇺🇸🇬🇧 English"
};

const INSTANCE_NAMES = /^(category|usertype|usersubtype)-name-/;

export async function init() {
    var data = {};
    var cats = await vigiloconfig.getCategories();
    // User types of the instance (backend >= 0.0.42), null on older instances
    var usertypes = await vigiloconfig.getUsertypes();
    for (var i in LANGUAGES) {
        data[i] = {
            "translation": require("../i18n/" + i + ".json")
        };
        for (var j in cats){
            if (cats[j].i18n[i] !== undefined){
                data[i].translation["category-name-"+cats[j].id] = cats[j].i18n[i];
            } else {
                data[i].translation["category-name-"+cats[j].id] = cats[j].name;
            }
        }
        for (var k in usertypes){
            data[i].translation["usertype-name-"+usertypes[k].id] =
                (usertypes[k].i18n[i] !== undefined && usertypes[k].i18n[i] !== "") ? usertypes[k].i18n[i] : usertypes[k].name;
            // Subtypes (backend >= 0.0.43)
            var subs = usertypes[k].subtypes || [];
            for (var s in subs){
                data[i].translation["usersubtype-name-"+subs[s].id] =
                    (subs[s].i18n[i] !== undefined && subs[s].i18n[i] !== "") ? subs[s].i18n[i] : subs[s].name;
            }
        }
        $("#modal-i18n .modal-content .collection").append(`<a href="#!" data-action="set-lang" data-lang="${i}" class="collection-item">${LANGUAGES[i]}</a>`)
    }
    i18next.init({
        lng: 'fr_FR',
        resources: data
    }, function (err, t) {
        update()
    });

    // Check if the modal if defined (as it's not done on /stats-iframe.html)
    if ($("#modal-i18n").length > 0) {
      M.Modal.init($("#modal-i18n"));
      setLang(localDataManager.getLang());
    }
}
function update(){
    $('[data-i18n]').each(function(){
        var key = String($(this).data('i18n'));
        // Names given by the instance or vigilo-conf: text only. The other texts are the
        // application's own (src/i18n), some contain HTML.
        if (INSTANCE_NAMES.test(key)) {
            this.textContent = i18next.t(key);
        } else {
            this.innerHTML = i18next.t(key);
        }
    })
    $('[data-i18n-attr]').each(function(){
        var map = $(this).data('i18n-attr');
        for (var i in map) {
            $(this).attr(i, i18next.t(map[i]))
        }
    })
    $('[data-i18n-date]').each(function(){
        var mdate = new Date($(this).data('i18n-date'));
        this.textContent = mdate.toLocaleString(i18next.language.split("_")[0]);
    })
}
function setLang(lang) {
    i18next.changeLanguage(lang);
    localDataManager.setLang(lang);
    update()
    M.Modal.getInstance($("#modal-i18n")).close();
}
window.setLang = setLang
