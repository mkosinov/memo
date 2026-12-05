/** GH #708, раздел 3: прокрутка к расписанию на первой же отрисовке — встроенный
 * <script> в статическом HTML, он выполняется при разборе страницы (после
 * стилей, до скриптов приложения). try/catch — ошибка не задевает страницу;
 * history.scrollRestoration = 'manual' — иначе перезагрузка вернёт позицию
 * браузера вместо нашей. app/page.tsx вставляет его через
 * dangerouslySetInnerHTML; после подключения скриптов HomeUrlState повторяет
 * прокрутку один раз — второй слой на случай, когда скрипт не сработал. */
export const LOCATION_LINK_SCROLL_SCRIPT = `(function(){try{var k=new URLSearchParams(window.location.search).getAll('locations'),i;for(i=0;i<k.length;i++){if(k[i].trim()){break;}}if(i===k.length){return;}history.scrollRestoration='manual';var t=document.getElementById('schedule');if(t){t.scrollIntoView();}}catch(e){}})();`;
