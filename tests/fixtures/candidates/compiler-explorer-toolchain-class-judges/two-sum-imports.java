/*
 * import java.awt.List;
 */
import java.util.HashMap;
import java.util.Map;
import java.util.stream.IntStream; // pasted from an IDE
import static java.lang.Math.subtractExact;

public class Solution {
    public int[] matchDisputedCharge(int[] nums, int target) {
        Map<Integer, Integer> seen = new HashMap<>();
        for (int i = 0; i < nums.length; i++) {
            Integer j = seen.get(subtractExact(target, nums[i]));
            if (j != null) return IntStream.of(j, i).toArray();
            seen.put(nums[i], i);
        }
        return new int[0];
    }
}
