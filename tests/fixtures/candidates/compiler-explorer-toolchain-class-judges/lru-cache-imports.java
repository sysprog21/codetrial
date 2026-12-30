import java.util.*;

public class ThumbnailStore {
    private final Map<Integer, Integer> images;

    public ThumbnailStore(int capacity) {
        images = new LinkedHashMap<Integer, Integer>(16, 0.75f, true) {
            protected boolean removeEldestEntry(Map.Entry<Integer, Integer> eldest) { return size() > capacity; }
        };
    }
    public int get(int key) { return images.getOrDefault(key, -1); }
    public void put(int key, int value) { images.put(key, value); }
}
