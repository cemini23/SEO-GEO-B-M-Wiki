// Fill missing Substack letters in any list marked ul.letters.
// A list with data-series="flavor-origins" only receives series posts.
// The Worker caches /api/latest for 60 seconds, so a scheduled post appears
// within a minute of publishing, with no deploy and no local cron.
(function () {
  var lists = document.querySelectorAll("ul.letters");
  if (!lists.length) return;

  function matchesSeries(post, series) {
    if (!series) return true;
    if (series !== "flavor-origins") return true;

    var tags = Array.isArray(post.tags) ? post.tags : [];
    var tagged = tags.some(function (tag) {
      var normal = String(tag).toLowerCase().replace(/[^a-z]/g, "");
      return normal.indexOf("flavororigins") !== -1 || normal === "atlas";
    });
    if (tagged) return true;

    var haystack = String(post.title || "") + " " + String(post.slug || "");
    return /flavor\s*origins|world spirits|world spice|coffee|\btea\b|atlas/i.test(haystack);
  }

  function build(post) {
    var item = document.createElement("li");
    item.dataset.live = "true";

    var link = document.createElement("a");
    link.href = post.url;
    link.textContent = post.title;
    item.appendChild(link);

    if (post.date) {
      var date = new Date(post.date);
      if (!isNaN(date.getTime())) {
        item.appendChild(document.createTextNode(" - "));
        var time = document.createElement("time");
        time.dateTime = date.toISOString().slice(0, 10);
        time.textContent = date.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
        });
        item.appendChild(time);
      }
    }

    return item;
  }

  fetch("/api/latest", { headers: { Accept: "application/json" } })
    .then(function (response) {
      return response.ok ? response.json() : null;
    })
    .then(function (data) {
      var posts = data && Array.isArray(data.posts)
        ? data.posts
        : (data && data.url ? [data] : []);
      if (!posts.length) return;

      Array.prototype.forEach.call(lists, function (list) {
        var series = list.getAttribute("data-series") || "";
        var existing = Array.prototype.map.call(
          list.querySelectorAll("a"),
          function (link) {
            return link.href;
          }
        );
        var missing = posts.filter(function (post) {
          return post && post.url && post.title &&
            matchesSeries(post, series) &&
            existing.indexOf(post.url) === -1;
        });

        // posts arrive newest-first; insert oldest-first so the newest ends on top.
        for (var index = missing.length - 1; index >= 0; index -= 1) {
          list.insertBefore(build(missing[index]), list.firstChild);
        }
      });
    })
    .catch(function () {
      // The static list stays as the fallback.
    });
})();
